# rtsp-onvif pan and tilt: what was read, and what the live check must confirm

Facts for the story "Steer gateway cameras" in the Devices and Bodies epic. Written on 21 November 2026 from the ONVIF PTZ and Media service definitions and from what the owner's camera reported by hand on 4 and 19 November 2026. A fact not yet read from a real camera by the Gateway program is marked "not yet verified". The owner's live check (task 6) replaces each of those with what the camera reports. No login, address or device id is recorded here.

## The ONVIF calls the Gateway uses

Every call is a SOAP 1.2 POST signed with the camera's own login (WS-Security UsernameToken, password digest), with the clock offset the Gateway already reads with `GetSystemDateAndTime`. Namespaces:

| Prefix | Namespace |
|---|---|
| `tds` | `http://www.onvif.org/ver10/device/wsdl` (device service, already used) |
| `trt` | `http://www.onvif.org/ver10/media/wsdl` (media service) |
| `tptz` | `http://www.onvif.org/ver20/ptz/wsdl` (PTZ service) |
| `tt` | `http://www.onvif.org/ver10/schema` (shared types) |

| Call | Sent to | Request | What the Gateway reads from the answer |
|---|---|---|---|
| `tds:GetCapabilities` | device service | `<tds:Category>All</tds:Category>` | `tt:PTZ/tt:XAddr` (the PTZ service address) and `tt:Media/tt:XAddr` (the media service address). No `PTZ` element means the camera has no PTZ service. |
| `trt:GetProfiles` | media service | nothing | The first `trt:Profiles` (attribute `token`) that holds a `tt:PTZConfiguration`; its `tt:NodeToken`. |
| `tptz:GetNodes` | PTZ service | nothing | Each `tptz:PTZNode` (attribute `token`): `tt:SupportedPTZSpaces/tt:AbsolutePanTiltPositionSpace` with `tt:URI`, `tt:XRange/tt:Min`, `tt:XRange/tt:Max`, `tt:YRange/tt:Min`, `tt:YRange/tt:Max`; `tt:MaximumNumberOfPresets`; `tt:HomeSupported`. |
| `tptz:GetStatus` | PTZ service | `<tptz:ProfileToken>` | `tptz:PTZStatus/tt:Position/tt:PanTilt` attributes `x` (pan) and `y` (tilt); `tt:MoveStatus/tt:PanTilt` text `IDLE`, `MOVING` or `UNKNOWN`. |
| `tptz:GetPresets` | PTZ service | `<tptz:ProfileToken>` | Each `tptz:Preset` (attribute `token`) with `tt:Name` and `tt:PTZPosition/tt:PanTilt` (`x`, `y`). A preset with no `PTZPosition` has no position the Gateway can judge. |
| `tptz:AbsoluteMove` | PTZ service | `<tptz:ProfileToken>`, `<tptz:Position><tt:PanTilt x=".." y=".." space="…/PositionGenericSpace"/></tptz:Position>` | Nothing; an empty answer is accepted. |
| `tptz:GotoPreset` | PTZ service | `<tptz:ProfileToken>`, `<tptz:PresetToken>` | Nothing; an empty answer is accepted. |

The generic absolute space is `http://www.onvif.org/ver10/tptz/PanTiltSpaces/PositionGenericSpace`, from -1 to 1 on each axis.

Calls the program never makes: `tptz:SetPreset`, `tptz:RemovePreset`, `tptz:SetHomePosition`, `tptz:GotoHomePosition`, `tptz:ContinuousMove`, `tptz:RelativeMove`, and anything that changes the camera's patrol or tracking. A test sends every request through a fake camera and checks that none of these names is ever sent.

## The first camera, the TP-Link Tapo C520WS

| Fact | Value | Read from |
|---|---|---|
| Local control protocol | ONVIF on port 2020, signed in with the camera account | Home Gateway design, test of 4 November 2026 |
| Spaces | Absolute, relative and continuous pan and tilt in the generic spaces, -1 to 1 on each axis | `artifacts/capability-manifest/tapo-c520ws.json`, 19 November 2026 |
| Presets | Up to 8, none saved on 19 November | Same |
| Home position | None | Same |
| Zoom | None | Same |
| Positions reported | Pan 0.464286, 0.563492, 0.261905 (steps of 1/84, about 0.012) | Same |
| Tilt | Read -1 throughout on 19 November; on 4 November tilt commands were accepted and no movement was seen | Same, and the Home Gateway design |
| Patrol | The maker's patrol moves it on its own about every 10 minutes | Same |
| Position_Tolerance shipped | 0.03 (two steps) | This story's registry entry. Positions read back within about 0.02 of the request in the live check, so 0.03 holds |
| Which way each end of pan and tilt points | Tilt: 1 points down, -1 is the top of its range, where it rests. Pan: not yet recorded | Live check, 24 November 2026 |
| Whether tilt moves | Yes: a Mate's looks at tilt -0.5 and 1 each read back where they were asked. It reads -1 at rest, which is why earlier reads never changed | Live check, 24 November 2026 |
| What the Gateway program reads for its spaces and presets | The generic -1 to 1 spaces on both axes; looks across the whole range read back where they were asked | Live check, 23 and 24 November 2026 |

## Live check results

Run by the owner on 23 and 24 November 2026 at the cottage, on the Deck cam (Tapo C520WS) and the Indoor cottage camera (Tapo C200), both through the cottage iMac's Gateway (0.5.0 to 0.5.4). Read from the World's action records and the Gateway's log on 24 November.

- **Take a picture (6.2).** The owner's Try it worked on both cameras: the Indoor camera at 00:24 and the Deck cam at 08:58 on 24 November, each "Its picture came back after the command." The Indoor camera's first two tries (00:21 and 00:22) sent nothing, because a camera just plugged in could not be tested for 30 minutes; fixed in Gateway 0.5.0 (Requirement 12). Mates have taken pictures with both since.
- **Free look (6.3).** The owner's Try it worked on both: the Indoor camera to pan -0.08, tilt 0.08, and the Deck cam to pan -0.54, tilt -1, each confirmed by the position read back. Positions came back within about 0.02 of the request (-0.2, 0.4 read as -0.18, 0.38).
- **Tilt moves, and 1 is down.** The Deck cam reads tilt -1 at rest. On 24 November at 18:56 to 18:59 its Mate looked at tilt -0.5, then -1, then 1; 1 pointed down. The look at -1 was "not sure it worked", correctly: the camera was already there. The Mate first thought -1 was down, and has learned it since. The Indoor camera tilts from -0.5 to 0.4.
- **Saved views (6.4).** The Indoor camera has Kitchen and Living Room Sofa; the Deck cam has East hill and Backyard. Mates' looks at Kitchen (01:41), The hill (09:04, since renamed East hill) and Backyard (13:24) each worked, confirmed by the position read back. The owner's own Try it on Kitchen at 00:40 was "not sure it worked": a Tapo reports IDLE while still turning, so the still was taken before the move. Fixed in Gateway 0.5.1, which waits for the position to settle.
- **A Mate's looks (6.5).** Mates asked for about 25 free looks and three views in the Channel, each approved, and every one after 0.5.1 worked. With no narrowed range saved, a Mate's free look may point anywhere the camera turns (Requirement 4.5 as changed on 24 November); the Deck cam's saved range is the whole -1 to 1.
- **Turning back.** Each look ended with "Turned back after looking at …". Once, at 16:29 on the Indoor camera, the turn back reached pan 1.00 but stayed at tilt 0.38 ("but it did not get there"). The camera stayed there, so every later look started from tilt 0.4 and turned back to it, as Requirement 7 asks. The look before it had begun during the previous hold, and the Gateway kept the first look's way back, as designed; the camera itself did not finish the tilt. The owner decided on 24 November not to retry a missed turn back: the Gateway says when it happens.
- **The patrol (6.6).** The Deck cam's own patrol shows up about every 10 minutes as "Moved on its own." At 09:00 on 24 November a patrol move during a hold ended it with "Moved on its own while holding … so it was not turned back", as Requirement 7 asks. No motion was reported during the Indoor camera's run of turns from 15:59 to 16:34.
- **No login anywhere (6.7).** Every saved login value of the iMac's six devices was compared with `gateway.log` and `camera-events.jsonl`: none appears, nor any address on the home network or a stream address with credentials. The owner saw no login detail on either camera's card.
- **Confirmed by the owner on 24 November:** the free look's directions, a Mate's free look refused while its switch is Off and kept inside a narrowed range, and the card's note that the Deck cam moves on its own.
