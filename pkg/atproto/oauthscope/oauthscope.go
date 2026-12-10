// Package oauthscope implements semantic ATProto OAuth permission scope
// parsing and containment matching per https://atproto.com/specs/permission.
// It mirrors js/core/src/lib/oauth-scopes.ts on the frontend.
package oauthscope

import (
	"net/url"
	"strings"

	"github.com/bluesky-social/indigo/atproto/syntax"
)

var allRepoActions = []string{"create", "update", "delete"}

type permKind int

const (
	kindRepo permKind = iota
	kindRPC
	kindBlob
	kindAccount
	kindIdentity
	kindInclude
	kindOpaque
)

type parsedPermission struct {
	kind        permKind
	collections []string
	actions     []string
	lxms        []string
	aud         string
	accepts     []string
	attr        string
	action      string
	nsid        string
	raw         string
}

type rpcGrant struct {
	lxm string
	aud string
}

type permissionSet struct {
	repo     map[string]struct{}
	rpc      []rpcGrant
	blob     map[string]struct{}
	account  map[string]struct{}
	identity map[string]struct{}
	include  map[string]struct{}
	opaque   map[string]struct{}
}

func isPrintableASCII(s string) bool {
	if s == "" {
		return false
	}
	for i := range len(s) {
		if s[i] < 0x21 || s[i] > 0x7e {
			return false
		}
	}
	return true
}

// isValidNSID validates ATProto NSID syntax via indigo's canonical parser.
func isValidNSID(s string) bool {
	_, err := syntax.ParseNSID(s)
	return err == nil
}

func resolveSingleAttr(hasPositional bool, positional string, param []string, exists bool) (string, bool) {
	if hasPositional && exists {
		return "", false
	}
	if hasPositional {
		return positional, true
	}
	if len(param) == 1 {
		return param[0], true
	}
	return "", false
}

func isValidBlobAccept(s string) bool {
	if s == "*/*" {
		return true
	}
	t, sub, ok := strings.Cut(s, "/")
	if !ok || strings.Contains(sub, "/") {
		return false
	}
	if t == "" || t == "*" || sub == "" || sub == "**" {
		return false
	}
	return true
}

func isValidServiceRef(s string) bool {
	if !strings.HasPrefix(s, "did:") {
		return false
	}
	did, frag, ok := strings.Cut(s, "#")
	if !ok || frag == "" || strings.Contains(frag, "#") {
		return false
	}
	return len(strings.Split(did, ":")) >= 3 && len(did) > 4
}

func isKnownResource(r string) bool {
	switch r {
	case "repo", "rpc", "blob", "account", "identity", "include":
		return true
	default:
		return false
	}
}

// parseQueryParams decodes percent-encoded query parameters without turning
// '+' into a space, since '+' is a literal character in ATProto scopes (e.g.
// blob MIME types like image/svg+xml).
func parseQueryParams(query string) (map[string][]string, bool) {
	params := map[string][]string{}
	if query == "" {
		return params, true
	}
	for _, pair := range strings.Split(query, "&") {
		if pair == "" {
			return nil, false
		}
		rawK, rawV, ok := strings.Cut(pair, "=")
		if !ok || rawK == "" {
			return nil, false
		}
		k, err := url.PathUnescape(rawK)
		if err != nil || k == "" {
			return nil, false
		}
		v, err := url.PathUnescape(rawV)
		if err != nil {
			return nil, false
		}
		params[k] = append(params[k], v)
	}
	return params, true
}

func hasOnlyKeys(params map[string][]string, allowed ...string) bool {
	for k := range params {
		found := false
		for _, a := range allowed {
			if k == a {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}
	return true
}

func dedupeStrings(in []string) []string {
	seen := make(map[string]struct{}, len(in))
	out := make([]string, 0, len(in))
	for _, s := range in {
		if _, ok := seen[s]; ok {
			continue
		}
		seen[s] = struct{}{}
		out = append(out, s)
	}
	return out
}

func parseToken(token string) (parsedPermission, bool) {
	if !isPrintableASCII(token) {
		return parsedPermission{}, false
	}

	front, query, _ := strings.Cut(token, "?")
	resource, rawPositional, hasPositional := strings.Cut(front, ":")

	if !isKnownResource(resource) {
		return parsedPermission{kind: kindOpaque, raw: token}, true
	}

	var positional string
	if hasPositional {
		if rawPositional == "" {
			return parsedPermission{}, false
		}
		var err error
		positional, err = url.PathUnescape(rawPositional)
		if err != nil {
			return parsedPermission{}, false
		}
	}

	params, ok := parseQueryParams(query)
	if !ok {
		return parsedPermission{}, false
	}

	switch resource {
	case "repo":
		if !hasOnlyKeys(params, "collection", "action") {
			return parsedPermission{}, false
		}
		paramCols, hasParamCols := params["collection"]
		if hasPositional && hasParamCols {
			return parsedPermission{}, false
		}
		var cols []string
		if hasPositional {
			cols = []string{positional}
		} else {
			cols = paramCols
		}
		if len(cols) == 0 {
			return parsedPermission{}, false
		}
		for _, c := range cols {
			if c != "*" && !isValidNSID(c) {
				return parsedPermission{}, false
			}
		}
		paramActs, hasParamActs := params["action"]
		var acts []string
		if !hasParamActs {
			acts = allRepoActions
		} else {
			if len(paramActs) == 0 {
				return parsedPermission{}, false
			}
			for _, a := range paramActs {
				if a != "create" && a != "update" && a != "delete" {
					return parsedPermission{}, false
				}
			}
			acts = dedupeStrings(paramActs)
		}
		return parsedPermission{
			kind:        kindRepo,
			collections: dedupeStrings(cols),
			actions:     acts,
		}, true

	case "rpc":
		if !hasOnlyKeys(params, "lxm", "aud") {
			return parsedPermission{}, false
		}
		paramLxms, hasParamLxms := params["lxm"]
		if hasPositional && hasParamLxms {
			return parsedPermission{}, false
		}
		var lxms []string
		if hasPositional {
			lxms = []string{positional}
		} else {
			lxms = paramLxms
		}
		if len(lxms) == 0 {
			return parsedPermission{}, false
		}
		paramAud := params["aud"]
		if len(paramAud) != 1 {
			return parsedPermission{}, false
		}
		aud := paramAud[0]
		if aud != "*" && !isValidServiceRef(aud) {
			return parsedPermission{}, false
		}
		for _, lxm := range lxms {
			if lxm == "*" {
				if aud == "*" {
					return parsedPermission{}, false
				}
			} else if !isValidNSID(lxm) {
				return parsedPermission{}, false
			}
		}
		return parsedPermission{
			kind: kindRPC,
			lxms: dedupeStrings(lxms),
			aud:  aud,
		}, true

	case "blob":
		if !hasOnlyKeys(params, "accept") {
			return parsedPermission{}, false
		}
		paramAccepts, hasParamAccepts := params["accept"]
		if hasPositional && hasParamAccepts {
			return parsedPermission{}, false
		}
		var rawAccepts []string
		if hasPositional {
			rawAccepts = []string{positional}
		} else {
			rawAccepts = paramAccepts
		}
		if len(rawAccepts) == 0 {
			return parsedPermission{}, false
		}
		accepts := make([]string, 0, len(rawAccepts))
		for _, a := range rawAccepts {
			lower := strings.ToLower(a)
			if !isValidBlobAccept(lower) {
				return parsedPermission{}, false
			}
			accepts = append(accepts, lower)
		}
		return parsedPermission{
			kind:    kindBlob,
			accepts: dedupeStrings(accepts),
		}, true

	case "account":
		if !hasOnlyKeys(params, "attr", "action") {
			return parsedPermission{}, false
		}
		paramAttr, hasParamAttr := params["attr"]
		attr, ok := resolveSingleAttr(hasPositional, positional, paramAttr, hasParamAttr)
		if !ok || (attr != "email" && attr != "repo") {
			return parsedPermission{}, false
		}
		action := "read"
		if paramAct, hasParamAct := params["action"]; hasParamAct {
			if len(paramAct) != 1 || (paramAct[0] != "read" && paramAct[0] != "manage") {
				return parsedPermission{}, false
			}
			action = paramAct[0]
		}
		return parsedPermission{
			kind:   kindAccount,
			attr:   attr,
			action: action,
		}, true

	case "identity":
		if !hasOnlyKeys(params, "attr") {
			return parsedPermission{}, false
		}
		paramAttr, hasParamAttr := params["attr"]
		attr, ok := resolveSingleAttr(hasPositional, positional, paramAttr, hasParamAttr)
		if !ok || (attr != "*" && attr != "handle") {
			return parsedPermission{}, false
		}
		return parsedPermission{
			kind: kindIdentity,
			attr: attr,
		}, true

	case "include":
		if !hasOnlyKeys(params, "nsid", "aud") {
			return parsedPermission{}, false
		}
		paramNSID, hasParamNSID := params["nsid"]
		nsid, ok := resolveSingleAttr(hasPositional, positional, paramNSID, hasParamNSID)
		if !ok || !isValidNSID(nsid) {
			return parsedPermission{}, false
		}
		aud := ""
		if paramAud, hasParamAud := params["aud"]; hasParamAud {
			if len(paramAud) != 1 || paramAud[0] == "" {
				return parsedPermission{}, false
			}
			aud = paramAud[0]
			if aud != "*" && !isValidServiceRef(aud) {
				return parsedPermission{}, false
			}
		}
		return parsedPermission{
			kind: kindInclude,
			nsid: nsid,
			aud:  aud,
		}, true
	}

	return parsedPermission{}, false
}

func buildPermissionSet(scope string) permissionSet {
	set := permissionSet{
		repo:     map[string]struct{}{},
		blob:     map[string]struct{}{},
		account:  map[string]struct{}{},
		identity: map[string]struct{}{},
		include:  map[string]struct{}{},
		opaque:   map[string]struct{}{},
	}

	for _, token := range strings.Fields(scope) {
		perm, ok := parseToken(token)
		if !ok {
			continue
		}
		switch perm.kind {
		case kindRepo:
			for _, c := range perm.collections {
				for _, a := range perm.actions {
					set.repo[c+"\x00"+a] = struct{}{}
				}
			}
		case kindRPC:
			for _, lxm := range perm.lxms {
				set.rpc = append(set.rpc, rpcGrant{lxm: lxm, aud: perm.aud})
			}
		case kindBlob:
			for _, accept := range perm.accepts {
				set.blob[accept] = struct{}{}
			}
		case kindAccount:
			set.account[perm.attr+"\x00"+perm.action] = struct{}{}
			if perm.action == "manage" {
				set.account[perm.attr+"\x00read"] = struct{}{}
			}
		case kindIdentity:
			set.identity[perm.attr] = struct{}{}
		case kindInclude:
			set.include[perm.nsid+"\x00"+perm.aud] = struct{}{}
		case kindOpaque:
			set.opaque[perm.raw] = struct{}{}
			switch perm.raw {
			case "transition:generic":
				for _, a := range allRepoActions {
					set.repo["*\x00"+a] = struct{}{}
				}
				set.blob["*/*"] = struct{}{}
			case "transition:email":
				set.account["email\x00read"] = struct{}{}
			}
		}
	}
	return set
}

func blobAcceptCovers(granted, wanted string) bool {
	if granted == "*/*" || granted == wanted {
		return true
	}
	if strings.HasSuffix(granted, "/*") {
		return strings.HasPrefix(wanted, granted[:len(granted)-1])
	}
	return false
}

func (g permissionSet) covers(wanted parsedPermission) bool {
	switch wanted.kind {
	case kindRepo:
		for _, c := range wanted.collections {
			for _, a := range wanted.actions {
				_, exact := g.repo[c+"\x00"+a]
				_, wild := g.repo["*\x00"+a]
				if !exact && !wild {
					return false
				}
			}
		}
		return true

	case kindRPC:
		_, hasGeneric := g.opaque["transition:generic"]
		_, hasChatBsky := g.opaque["transition:chat.bsky"]
		for _, lxm := range wanted.lxms {
			var coveredByTransition bool
			switch {
			case lxm == "*":
				coveredByTransition = hasGeneric && hasChatBsky
			case strings.HasPrefix(lxm, "chat.bsky."):
				coveredByTransition = hasChatBsky
			default:
				coveredByTransition = hasGeneric
			}
			if coveredByTransition {
				continue
			}
			covered := false
			for _, gr := range g.rpc {
				if (gr.lxm == "*" || gr.lxm == lxm) && (gr.aud == "*" || gr.aud == wanted.aud) {
					covered = true
					break
				}
			}
			if !covered {
				return false
			}
		}
		return true

	case kindBlob:
		for _, wAccept := range wanted.accepts {
			covered := false
			for gAccept := range g.blob {
				if blobAcceptCovers(gAccept, wAccept) {
					covered = true
					break
				}
			}
			if !covered {
				return false
			}
		}
		return true

	case kindAccount:
		_, ok := g.account[wanted.attr+"\x00"+wanted.action]
		return ok

	case kindIdentity:
		_, wild := g.identity["*"]
		_, exact := g.identity[wanted.attr]
		return wild || exact

	case kindInclude:
		_, ok := g.include[wanted.nsid+"\x00"+wanted.aud]
		return ok

	case kindOpaque:
		_, ok := g.opaque[wanted.raw]
		return ok
	}
	return false
}

// Grants reports whether the space-separated OAuth scope string `granted`
// semantically satisfies every permission in `wanted`.
func Grants(granted, wanted string) bool {
	wantedTokens := strings.Fields(wanted)
	if len(wantedTokens) == 0 {
		return true
	}
	if strings.TrimSpace(granted) == "" {
		return false
	}
	grantedSet := buildPermissionSet(granted)
	for _, token := range wantedTokens {
		perm, ok := parseToken(token)
		if !ok {
			return false
		}
		if !grantedSet.covers(perm) {
			return false
		}
	}
	return true
}

// SessionGrants reports whether a session's recorded scope satisfies `wanted`.
// An empty granted scope represents a legacy session from before scope tracking
// and is treated as a full grant.
func SessionGrants(granted, wanted string) bool {
	if strings.TrimSpace(granted) == "" {
		return true
	}
	return Grants(granted, wanted)
}
