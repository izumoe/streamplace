# Common UI Translations - English (US)

## General UI
loading = Loading...
error = Error
cancel = Cancel
confirm = Confirm
close = Close
open = Open
ok = OK
yes = Yes
no = No
continue = Continue
back = Back
next = Next
finish = Finish

## Actions
save = Save
delete = Delete
edit = Edit
create = Create
update = Update
refresh = Refresh

## Status Messages
success = Success
warning = Warning
info = Information
content-warning-badge = Intended for certain audiences
content-warning-title = Heads up!
content-warning-description = This may contain:

## Input Placeholders
canonical-url = Canonical URL
canonical-url-description = Link used in announcements. Leave blank to use this node’s stream page.
canonical-url-invalid = Enter a complete http:// or https:// URL.
send-push-notification = Send push notification
bluesky-post-permission-missing = you haven't given us permission to post Bluesky posts for you
bluesky-post-permission-sign-in = sign in again with Bluesky access enabled to change this.
search-placeholder = Search...
search-for-streamers = Search for streamers...
message-input = Enter your message...

## Authentication & Access
please-log-in-to-access-this-page = Please log in to access this page
go-to-settings = Go to Settings
go-back = Go Back
sign-in = Sign In
log-in = Log in
sign-up = Sign up
go-home = Go home
try-again = Try again
completing-sign-in = Completing sign-in…
already-logged-in = You're already logged in.
signed-in-as = Signed in as { $handle }
signed-in-as-code = Signed in as { $handle }
sign-in-description = Sign in with your Atmosphere account, such as your BlueSky account.
handle-label = Handle
redirecting = Redirecting…
sign-in-failed = Sign-in failed

## Demo and Testing
welcome-user = Welcome, { $username }!
notification-count = { $count ->
    [0] No notifications
    [1] One notification
   *[other] { $count } notifications
}

## Offline User
user-offline = user is offline
user-offline-message = { $source ->
    [streamer] Looks like <1>{ $handle } is offline</1>, but they recommend checking out:
   *[default] Looks like <1>{ $handle } is offline</1>, but we recommend checking out:
}
user-offline-no-recommendations =
  Looks like <1>{ $handle } is offline</1> right now.
  Check back later.
syndicate = Syndicate
syndicate-status = Syndicated — syncing this account
syndicate-failed = Couldn’t syndicate this account
streaming-title = streaming { $title }
viewer-count = { $count ->
    [0] 0 viewers
    [1] 1 viewer
   *[other] { $count } viewers
}

## PDS Host Selector
pds-selector-title = New to the Atmosphere?
pds-selector-description = Choose where your Atmosphere account is hosted. You can use it with { $network }, Streamplace, and other Atmosphere apps.
pds-selector-show-other-hosts = See { $count } other account hosts
pds-selector-custom-label = Another account host
pds-selector-custom-description = Enter your own account host URL
pds-selector-custom-url-label = Account host URL
pds-selector-custom-url-placeholder = https://pds.example.com
pds-selector-learn-more = Learn more about self-hosting
pds-selector-info = Each host has their own policies and reliability standards. Your account data lives on the host you choose, and you can migrate later.
pds-selector-different-policies = Streamplace has separate moderation policies. You can be banned from Streamplace regardless of which account host you choose.
pds-selector-read-policies = Read { $label }'s <tosLink>Terms of Service</tosLink> and <privacyLink>Privacy Policy</privacyLink> before continuing.
pds-selector-handle-policy-checkbox = I have read and agree to the <policyLink>handle policy</policyLink>
creator-not-found-title = User not found
creator-not-found-description = We couldn't find an Atmosphere account for { $handle }.
creator-lookup-failed-title = We couldn't load this creator
creator-lookup-failed-description = The Atmosphere directory isn't responding right now. Try again in a moment.

## Page not found
page-not-found-title = 404 — Page not found
page-not-found-description = The page you're looking for doesn't exist.

## Header
profile = Profile
more-results = More results

## Sidebar Navigation
nav-home = Home
nav-videos = Videos
nav-following = Following
nav-account = Account

## Chat
chat-no-messages = No messages yet
chat-scroll-to-top = Scroll to top
chat-scroll-to-bottom = Scroll to bottom
chat-reply-to-message = Reply to message
chat-pin-message = Pin message
chat-unpin-message = Unpin message
chat-dismiss-pinned = Dismiss pinned message
chat-view-profile-bluesky = View profile on { $network }
chat-send-message = Send a message
chat-replying-to = Replying to { $handle }
chat-insert-emoji = Insert emoji
chat-skin-tone = Skin tone
chat-send-button = Chat
chat-failed-send = Failed to send message
chat-log-in-to = Log in to chat
chat-pop-out = Pop out chat
chat-close = Close chat
chat-open = Open chat
chat-moderation-menu = Message options
chat-pin-until-stream-end = Until stream end
chat-pin-duration-minutes = { $count } min
chat-hide-message = Hide message
chat-block-user = Block user
chat-delete-message = Delete message
chat-delete-confirm = Are you sure? Click again to confirm.
streamer-fallback = Streamer
view-profile = View profile

## Moderation
moderation-error-title = Moderation action failed
moderation-message-pinned = Comment pinned
moderation-user-blocked = { $handle } has been blocked from this channel
moderation-hide-failed = Failed to hide message
moderation-block-failed = Failed to block user
moderation-pin-failed = Failed to pin message
moderation-delete-failed = Failed to delete message

## Moderators
moderators-title = Moderators
moderators-add = Add
moderators-adding = Adding…
moderators-loading = Loading moderators…
moderators-empty = No moderators yet
moderators-empty-hint = Add moderators to help manage your chat
moderators-add-title = Add Moderator
moderators-add-description = Enter the DID or handle of the user you want to add as a moderator and select their permissions.
moderators-handle-label = Moderator DID or handle
moderators-handle-placeholder = handle.bsky.social or did:plc:…
moderators-permissions-label = Permissions
moderators-permission-ban = Ban users
moderators-permission-ban-desc = Block users from chat
moderators-permission-hide = Hide messages
moderators-permission-hide-desc = Hide individual chat messages
moderators-permission-manage = Manage livestream
moderators-permission-manage-desc = Update stream title
moderators-permission-pin = Pin messages
moderators-permission-pin-desc = Pin and unpin chat messages
moderators-added-toast = Moderator added
moderators-add-failed = Failed to add moderator
moderators-remove = Remove
moderators-remove-title = Remove moderator?
moderators-remove-description = This will revoke all moderation permissions for { $handle }.
moderators-removed-toast = Moderator removed
moderators-remove-failed = Failed to remove moderator
moderators-expired = Expired
moderators-expires = Expires { $date }
moderators-error-required = Please enter a DID or handle
moderators-error-permissions = Please select at least one permission
moderators-cancel = Cancel

## Report
chat-report-message = Report message…
report-live-stream = Report Live Stream
report-something-else = Report Something Else
report-title = Report
report-description = Why are you submitting this report?
report-reason-spam = Spam
report-reason-spam-desc = Excessive unwanted promotion, replies, mentions
report-reason-violation = Rule Violation
report-reason-violation-desc = Direct, blatant violation of laws or terms of service
report-reason-misleading = Misleading Content
report-reason-misleading-desc = Misleading identity, affiliation, or content
report-reason-sexual = Sexual Content
report-reason-sexual-desc = Unwanted or mislabeled sexual content
report-reason-rude = Harassment
report-reason-rude-desc = Rude, harassing, explicit, or otherwise unwelcoming behavior
report-reason-other = Other
report-reason-other-desc = Reports not falling under another report category
report-comments-label = Additional comments (optional)
report-comments-placeholder = Provide additional context for this report…
report-submit = Submit
report-submitting = Submitting…
report-submitted = Report submitted
report-failed = Failed to submit report

## Badges
badge-moderator = Moderator
badge-streamer = Streamer
badge-vip = VIP
badge-bot = Bot
badge-event = Event
badge-fallback = Badge
badge-issued-by-streamplace = Issued by Streamplace
badge-issued-by = Issued by { $issuer }
badge-issued = Issued
badge-self-labeled = Self-labeled
badge-details = Badge details
badge-back-to-profile = Back to profile
badge-previous = Previous badge
badge-next = Next badge
badge-count = Badge { $current } of { $total }

## Stream Info
stream-details = Stream details
edit-title = Edit title
edit-title-dialog-title = Edit stream title
edit-title-label = Stream title
edit-title-saving = Saving…
edit-title-saved = Stream title updated
edit-title-failed = Failed to update stream title
activity-events = Events
activity-just-chatting = Just Chatting
activity-music = Music
activity-art = Art
activity-software-dev = Software Dev
activity-cooking = Cooking
activity-miniatures = Miniatures
activity-makers-crafting = Makers & Crafting
activity-fitness = Fitness
activity-sports = Sports
watching-count = { $count } watching
follow = Follow
share-copy = Copy
share-copied = Copied
share-copy-link = Copy Link
share-copy-embed-code = Copy Embed Code
share-copy-embed-url = Copy Embed URL
share-copy-failed = Couldn’t copy that
share-video = Share
share-video-message = Watch { $title } on Streamplace
share-to-bluesky = Share to { $network }
share-more-options = More sharing options
share-failed = Couldn’t open sharing options
like-video = Like
unlike-video = Unlike
like-update-failed = Couldn’t update like
like-state-restored = Your previous like state was restored.
more-actions = More actions
video-tools = Video tools
video-embed = Embed
more-details = More details
less-details = Less details

## Video Player
offline = Offline
live-badge = Live
player-buffering = Buffering
reconnecting = Reconnecting…
stream-may-resume = The stream may resume shortly.
stream-offline = Stream offline
user-not-streaming = { $user } is not currently streaming
stream-is-offline-title = Stream is offline
user-not-streaming-check-back = { $user } is not currently streaming. Check back later.
back-to-home = Back to home
download-video = Download video
untitled = Untitled
default-stream-title = A livestream!
pip-enter = Picture-in-picture
pip-exit = Exit picture-in-picture
theatre-enter = Theatre mode
theatre-exit = Exit theatre mode
playback-started-elsewhere = Playback started elsewhere.
play-here = Play here

## Notifications
teleporting-in = Teleporting in
teleporting-to = Teleporting to { $handle }

## Teleport dialog
teleport-dialog-title = Teleport to another live streamer
teleport-dialog-description = Select a streamer to teleport your viewers to their stream.
teleport-unknown-streamer = Unknown streamer
teleport-search-label = Search live streams
teleport-search-placeholder = Search by handle or title
teleport-loading-streamers = Loading live streamers…
teleport-empty-streamers = No live streamers found.
teleport-no-matching-streamers = No matching live streamers found.
teleport-viewer-count = { $count ->
    [one] { $count } viewer
   *[other] { $count } viewers
}
teleport-countdown = Countdown
teleport-seconds-range = seconds (5–300)
teleport-countdown-error = Countdown must be between 5 and 300 seconds.
teleport-selection-expired = That streamer is no longer live. Choose another streamer.
teleport-starting = Starting…
teleport-start = Teleport
teleport-error-streamer-only = Only the streamer of the current livestream can start a teleport.
teleport-error-not-live = Start a livestream before starting a teleport.
teleport-error-handle-format = Enter a valid handle, such as handle.bsky.social.
teleport-error-countdown-number = Countdown must be a number of seconds.
teleport-error-self = You cannot teleport to yourself.
teleport-error-resolve-handle = Could not find @{ $handle }.
teleport-error-create = Could not start the teleport.

## Video Card
views-count = { $count ->
    [one] { $count } view
   *[other] { $count } views
}
likes-count = { $count ->
    [one] { $count } like
   *[other] { $count } likes
}

## Home Page
could-not-load-streams = Could not load streams. You might be offline.
live-now-count = { $count ->
    [one] { $count } person live now
   *[other] { $count } people live now
}
no-one-streaming = No one is streaming right now
check-back-later = Check back later?
hero-title = The video layer for everything.
hero-description = Streamplace is a streaming platform built on the AT Protocol.
learn-more = Learn more

## Videos Page
videos-title = Videos
no-videos-yet = No videos yet.
could-not-load-videos = Couldn't load videos: { $error }

## Search Page
no-results-for = No results for "{ $query }"
find-streamers = Find streamers by name or handle
search = Search
search-failed = Search failed

## Error Boundary
something-went-wrong = Something went wrong
unexpected-error = An unexpected error occurred.

## Web App - Upload
upload-add-tag = Add tag, press Enter
upload-add-thumbnail = Add thumbnail image
upload-cancel = Cancel
upload-choose-file = Choose a video file
upload-choose-file-btn = Choose file
upload-content-warnings = Content Warnings
upload-delete = Delete
upload-deleting = Deleting...
upload-description = Description
upload-description-placeholder = Describe your video...
upload-details = Details
upload-file = File
upload-license = License
upload-optional-info = Optional · JPG, PNG up to 975KB
upload-preparing = Preparing upload...
upload-processing = Processing video
upload-publish = Publish
upload-published = Published
upload-publishing = Publishing...
upload-publishing-btn = Publishing...
upload-ready-publish = Ready to publish
upload-status = Status
upload-tags = Tags
upload-thumbnail = Thumbnail
upload-thumbnail-preview = Thumbnail preview
upload-title = Title
upload-title-placeholder = Give your video a title
upload-update-video = Update Video
upload-updating = Updating...
upload-view-video = View video →
upload-waiting-process = Waiting to process...

## Web App - Stream Key
create-key-description-delete-if-exposed = If you think your stream key has been exposed, delete it immediately and create a new key.
create-key-description-staff = We will never, ever, ask for your key.
create-key-do-not-share = DO NOT SHARE THIS KEY, including showing it on stream. Anyone in possession of your key may be able to stream from your account.
create-key-title = Are you sure about creating a new stream key?
create-stream-key = Create Stream Key
stream-key = Stream Key
stream-key-help = Your stream key identifies you to Streamplace. You can have more than one stream key at a time, and it's a good idea to prune old keys that you aren't using via the key manager.
stream-key-info-description = For security reasons, you won't be able to view it again through your account. If you lose this stream key, you'll need to generate a new one.
stream-key-label = Stream Key
stream-key-save-now = Please save this stream key somewhere safe.

## Web App - Metadata & Settings
allow-everyone-archive = Allow everyone to archive your content indefinitely
allow-everyone-distribute = Allow everyone to distribute your content
allowed-broadcasters = Allowed Broadcasters
allowed-broadcasters-help = Enter the DIDs of the broadcasters you want to allow, one per line.
content-rights = Content Rights
content-rights-help = Optional copyright and license information for your stream.
content-warnings = Content Warnings
content-warnings-help = You're required to flag your stream with themes that viewers may want a heads-up about.
copied-to-clipboard = Copied to clipboard
copy-link = Copy link
copyright-notice = Copyright Notice
copyright-year = Copyright Year
credit-line = Credit Line
custom-license = Custom…
custom-license-url = Custom License URL/Text
delete-after = Delete After
delete-after-help = Duration in seconds. Leave blank for no specified deadline.
distribution = Distribution
distribution-help = Control who can redistribute your stream and for how long archives are kept.
editing-video = Editing video
failed-to-create-key = Failed to create key
go-to-video = Go to video
key-manager = Key Manager
license = License
login-to-manage-videos = Please log in to manage your videos.
login-to-upload = Please log in to upload videos.
metadata = Metadata
metadata-learn-more = Learn more about content metadata
metadata-save-failed = Failed to save metadata
metadata-saved = Metadata saved
moderation = Moderation
moderation-help = Add/remove stream moderators. Moderators can hide chat messages and time out users in your chat.
nav-dashboard = Dashboard
nav-settings = Settings
no-videos-yet-upload = No videos yet.
optional = Optional
required = Required
select-license = Select a license…

## Login
login-show-live-on-bluesky = Show when I'm live on { $network }
login-show-live-on-bluesky-description = Gives your { $network } avatar the red LIVE ring while you stream and lets Streamplace post announcements for you. Uncheck to sign in without granting any access to your { $network } account.

## Video Player - Controls
player-play = Play
player-pause = Pause
player-mute = Mute
player-unmute = Unmute
player-seek = Seek
player-settings = Settings
player-speed = Playback speed
player-speed-normal = Normal
player-frame = Frame by frame
player-frame-previous = Previous frame
player-frame-next = Next frame
player-frame-paused = Pause the video to step through frames.
player-feedback-speed = Playback speed: { $speed }×
player-feedback-volume = Volume: { $volume }%
player-feedback-seek = Seek to { $time }
player-feedback-frame = { $frame } at { $time }
player-feedback-muted = Muted
player-feedback-unmuted = Unmuted
player-audio-mix = Audio mix
player-audio-full-mix = Use full mix
player-audio-mix-loading = Preparing audio mix…
player-audio-mix-unavailable = Custom mix unavailable. Playing the full mix.
player-fullscreen = Fullscreen
player-exit-fullscreen = Exit fullscreen
player-theatre = Theatre mode
player-exit-theatre = Exit theatre mode
player-pip = Picture-in-picture
player-exit-pip = Exit picture-in-picture
player-danmu = Danmu
player-enable-danmu = Enable danmu
player-disable-danmu = Disable danmu
player-quality = Quality
player-latency = Latency
player-quality-auto = Auto

## Video Player - Stats panel
player-stats = Stats for Nerds
player-stats-resolution = Resolution
player-stats-viewport = Viewport
player-stats-bitrate = Bitrate
player-stats-rendition-bitrate = Catalog bitrate
player-stats-available-bandwidth = Avail. bandwidth
player-stats-skipped = Skipped
player-stats-buffer = Buffer
player-stats-codecs = Codecs
player-stats-protocol = Protocol
player-stats-latency-mode = Latency Mode
player-stats-render-surface = Render Surface
player-stats-session = Session
player-protocol-webrtc = WebRTC
player-protocol-hls = HLS
player-latency-low = Low Latency
player-latency-standard = Standard

## Video Player - Errors
player-error-network = Network error
player-error-playback = Playback error
player-error-format = Stream format not supported
player-error-stream-not-live = Stream not live
player-error-network-retrying = Network error. Retrying.
player-error-media-recovering = Media error. Recovering.
player-error-hls-unsupported = Your browser doesn't support HLS playback.
player-error-stream-unavailable = Stream unavailable. Stopped reconnecting.
player-error-sdp-failed = Failed to create SDP offer
player-error-ice-failed = Failed to gather ICE candidates
player-error-negotiation-failed = WebRTC negotiation failed
player-error-stream-stalled = Stream stalled. Reconnecting.
player-error-connection-lost = Connection lost. Reconnecting.

## Upload
upload-error-format = File doesn't appear to be a supported video format (MP4, WebM, MKV, MOV, AVI, OGG, FLV, MPEG-TS).
upload-error-timeout = Processing timed out. Please try again later.
upload-error-processing = Processing failed
upload-error-not-logged-in = Not logged in
upload-title-untitled = Untitled

## Emoji picker
emoji-skin-tone = Skin tone
emoji-search = Search emoji…

player-stats-stream-details = Stream details
player-stats-broadcaster-delay = Broadcaster → viewer
player-stats-not-measured = Not measured
player-stats-broadcaster-delay-help = Capture-to-display timing is not supplied by this stream. Live edge delay excludes capture, encoding and server processing.
player-stats-server-processing = Server processing
player-stats-server-processing-help = Per-stream signing and validation timings are not supplied to this player.
player-stats-live-edge-delay = Edge (est.)
player-stats-live-edge-delay-help = Displayed video behind the receiver's estimated live edge. This is not capture-to-display latency.
player-stats-playback-delay = Target
player-stats-playback-delay-help = Desired playback distance from the live edge. Edge (est.) is the measured distance and can sit above or below this target; Target is not added to Edge.
player-stats-publication-batch = Batch
player-stats-publication-batch-help = Duration of signed media delivered in a burst. This is media duration, not server processing time.
player-stats-rtt = Relay RTT
player-stats-rtt-help = Round-trip time to the connected relay, not one-way broadcaster latency.
player-stats-av-sync = A/V offset
player-stats-av-sync-help = Media timestamp difference. Positive means video is ahead of audio playout; excludes physical display and speaker delay.
player-stats-processing-delay = Proc avg
player-stats-processing-delay-help = WebRTC time from the first RTP packet of a video frame to decoded output, averaged over the current video stream. Includes assembly, buffering and decode; these timings overlap.
player-stats-decode-time = Decode avg
player-stats-decode-time-help = WebRTC video decode time per decoded frame, averaged over the current video stream.
player-stats-jitter-buffer = Jitter avg
player-stats-jitter-buffer-help = WebRTC video jitter buffer residence time per emitted frame, averaged over the current video stream.

player-stats-history-window = Last 60 seconds · collected while stats are open. Gaps mean no sample was received.
player-stats-group-playback = Playback delay
player-stats-group-playback-help = Receiver-side estimates. Batch duration and the delay target overlap with live edge delay; do not add them together.
player-stats-group-processing = Processing
player-stats-group-processing-help = WebRTC averages over the current video stream. Processing includes buffering and decode; these readings overlap.
player-stats-group-connection = Connection / A/V
player-stats-group-connection-help = RTT is to the relay. Positive video − audio means video is ahead; physical display and speaker delay are excluded.
player-stats-group-bandwidth = Bandwidth
player-stats-group-bandwidth-help = Estimates depend on the transport. Selected video bitrate and connection bandwidth are different measurements.
player-stats-no-processing = This transport does not report receiver processing timings.
player-stats-no-data = No measurements available for this transport.
player-stats-collecting = Collecting samples…
player-stats-stale = Readings are stale. Waiting for a fresh sample.
player-stats-history-short = last 60 s
player-stats-chart-label = { $group } over the last 60 seconds
player-stats-ttfb = TTFB

player-stats-buffer-help = Media buffered ahead of playback. WebRTC's element buffer excludes its internal jitter buffer.
player-stats-ttfb-help = The HLS client's time-to-first-byte estimate.
player-stats-bitrate-help = Transport-reported video bitrate. WebRTC samples received bytes; HLS reports rendition metadata.
player-stats-rendition-bitrate-help = The selected video's conservative catalog bitrate estimate, not measured network throughput.
player-stats-available-bandwidth-help = Estimated available connection bandwidth, not the selected video's bitrate.

ertmp-title = Expanded Broadcasting
ertmp-subtitle = Enhanced RTMP multitrack
ertmp-experimental-label = experimental
ertmp-description = Send multiple qualities from OBS so viewers can choose what fits their connection. Your node passes the video through without re-encoding it.
ertmp-experimental = Test each quality before going live.
ertmp-step-server = In OBS → Settings → Stream, choose <strong>Custom</strong> and enter your usual server URL and stream key.
ertmp-step-enable = Turn on <strong>Multitrack Video</strong> and <strong>Config Override</strong>, then paste the copied configuration. Leave bandwidth and track count on Auto. Use your main canvas and audio track 1.
ertmp-step-media = Match OBS Base (Canvas) and Output (Scaled) resolution, frame rate, and audio sample rate:
ertmp-encoder = Your encoding preset
ertmp-encoder-x264 = x264 (CPU)
ertmp-encoder-apple = Apple VideoToolbox
ertmp-copy = Copy OBS configuration
ertmp-open-stream-key = View stream key settings
ertmp-encoder-nvidia = NVIDIA NVENC
ertmp-encoder-amd = AMD AMF
ertmp-encoder-intel = Intel Quick Sync
ertmp-av1-requirements = 1440p uses AV1 and needs an RTX 40-series, RX 7000-series, or Intel Arc GPU or newer. Check that OBS lists an AV1 encoder for your GPU. Lower qualities use H.264.
ertmp-top-quality = Top quality
ertmp-frame-rate = Frame rate
ertmp-video-qualities = Bandwidth budget
ertmp-quality = Output
ertmp-bitrate-kbps = Bitrate (kbps)
ertmp-target-upload = Estimated upload
ertmp-encoder-field = Encoder
ertmp-audio-quality = Audio
ertmp-budget-overhead = Includes audio and an estimated 10% transport margin.
ertmp-requires-obs = Requires OBS 32 or newer
ertmp-1440-unavailable = 1440p · AV1 (needs an AV1 encoder)
ertmp-high-upload = High upload demand. Check your sustained upload speed before using this preset live.
ertmp-obs-setup = Set up in OBS

site-social-links = Social links
site-legal-links = Legal links

clip-button = Clip last 2 minutes
clip-dialog-title = Create a clip
clip-dialog-description = Trim the last 2 minutes of this stream and download it directly.
clip-disabled-node = Clips are disabled on this node
clip-disabled-streamer = Clips are disabled by this streamer
clip-restricted-mods = Clips are restricted to moderators only
clip-restricted-followers = Clips are restricted to followers only
clip-restricted-streamer-follows = Clips are restricted to people the streamer follows
clip-loading = Capturing last 2 minutes…
clip-download = Download MP4
clip-download-trimmed = Download trimmed MP4
clip-download-full = Download full 2m MP4
clip-downloading-trim = Preparing trimmed MP4…
clip-trim-in-browser = Trim & download in browser
clip-trimming-in-browser = Recording selection in browser…
clip-server-window-remaining = { $time } left for lossless trim
clip-server-window-expired = Server clip window expired. Trimming now records in your browser, or download the full 2m MP4 instantly.
clip-browser-trim-unsupported = Server clip window expired, and this browser cannot trim video locally. You can still download the full 2m MP4.
clip-browser-trim-badge = Browser trim
clip-full-only-badge = Full 2m only
clip-error-not-found = No published segments found in this time range yet. Try again in a few seconds.
clip-error-unavailable = Part of this range is still uploading on another node. Try again shortly.
clip-error-rate-limited = Too many clip requests. Please wait a few seconds and try again.
clip-error-not-allowed = You are not allowed to clip this stream.
clip-error-generic = Could not capture clip. Please try again.
clip-login-required = Sign in to create a clip
clip-retry = Try again
clip-range-start = Clip start
clip-range-end = Clip end
clip-in-label = IN
clip-out-label = OUT
clip-in-minus = Move clip start back 1 second
clip-in-plus = Move clip start forward 1 second
clip-out-minus = Move clip end back 1 second
clip-out-plus = Move clip end forward 1 second
clip-policy-title = Who can clip your streams
clip-policy-description = You can always clip your own stream unless clipping is disabled by the node.
clip-policy-off = Off
clip-policy-off-desc = Only you can clip your stream.
clip-policy-mods = Moderators only
clip-policy-mods-desc = Only moderators with the clip permission can clip.
clip-policy-following = Followers
clip-policy-following-desc = People who follow you (and clip mods) can clip.
clip-policy-streamer-follows = People you follow
clip-policy-streamer-follows-desc = Accounts you follow (and clip mods) can clip.
clip-policy-on = Everyone
clip-policy-on-desc = Any signed-in viewer can clip.
