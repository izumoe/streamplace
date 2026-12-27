---
title: place.stream.metadata.distributionPolicy
description: Reference for the place.stream.metadata.distributionPolicy lexicon
---

**Lexicon Version:** 1

## Definitions

<a name="main"></a>

### `main`

**Type:** `object`

Distribution and rebroadcast policy.

**Properties:**

| Name                  | Type              | Req'd | Description                                                                                                                                                                                                                                                                                                                                   | Constraints                                                 |
| --------------------- | ----------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `deleteAfter`         | `integer`         | ❌    | Duration in seconds after which segments should be deleted. Each segment will expire N seconds after its creation time. -1 to allow indefinite archival.                                                                                                                                                                                      |                                                             |
| `allowedBroadcasters` | Array of `string` | ❌    | List of did:webs of the broadcasters you want to allow to distribute your content. "*" allows anyone. Starting a line with a "!" bans that broadcaster.                                                                                                                                                                                       |                                                             |
| `allowGenAiTraining`  | `boolean`         | ❌    | Whether this content may be used as training data for generative AI models. Absent means undeclared; Streamplace treats undeclared as false and stamps an explicit value into every minted segment. Covers generative AI only — non-generative machine learning (e.g. moderation, accessibility, speech models) is not governed by this flag. |                                                             |
| `clippingPolicy`      | `string`          | ❌    | Whether viewers may create clips from this content: 'on' (default when undeclared; governed by clippingOKBy) or 'off' (only the creator may clip).                                                                                                                                                                                            | Enum: `on`, `off`                                           |
| `clippingOKBy`        | `string`          | ❌    | When clippingPolicy is 'on' (or undeclared), who may create clips: 'all' (any signed-in user; default), 'followers' (users who follow the streamer), 'streamerFollows' (users the streamer follows), or 'mods' (moderators holding the 'clip' permission).                                                                                    | Known Values: `all`, `followers`, `streamerFollows`, `mods` |

---

## Lexicon Source

```json
{
  "lexicon": 1,
  "id": "place.stream.metadata.distributionPolicy",
  "defs": {
    "main": {
      "type": "object",
      "description": "Distribution and rebroadcast policy.",
      "properties": {
        "deleteAfter": {
          "type": "integer",
          "description": "Duration in seconds after which segments should be deleted. Each segment will expire N seconds after its creation time. -1 to allow indefinite archival."
        },
        "allowedBroadcasters": {
          "type": "array",
          "description": "List of did:webs of the broadcasters you want to allow to distribute your content. \"*\" allows anyone. Starting a line with a \"!\" bans that broadcaster.",
          "items": {
            "type": "string"
          }
        },
        "allowGenAiTraining": {
          "type": "boolean",
          "description": "Whether this content may be used as training data for generative AI models. Absent means undeclared; Streamplace treats undeclared as false and stamps an explicit value into every minted segment. Covers generative AI only — non-generative machine learning (e.g. moderation, accessibility, speech models) is not governed by this flag."
        },
        "clippingPolicy": {
          "type": "string",
          "enum": ["on", "off"],
          "description": "Whether viewers may create clips from this content: 'on' (default when undeclared; governed by clippingOKBy) or 'off' (only the creator may clip)."
        },
        "clippingOKBy": {
          "type": "string",
          "knownValues": ["all", "followers", "streamerFollows", "mods"],
          "description": "When clippingPolicy is 'on' (or undeclared), who may create clips: 'all' (any signed-in user; default), 'followers' (users who follow the streamer), 'streamerFollows' (users the streamer follows), or 'mods' (moderators holding the 'clip' permission)."
        }
      }
    }
  }
}
```
