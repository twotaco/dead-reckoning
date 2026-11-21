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
| Position_Tolerance shipped | 0.03 (two steps) | This story's registry entry; not yet verified |
| Which way each end of pan and tilt points | Not yet verified | Live check |
| Whether tilt moves | Not yet verified | Live check |
| What the Gateway program reads for its spaces and presets | Not yet verified | Live check, task 6.1 |

## Live check results

Not yet run. Task 6 records here what the camera reported for its spaces and presets, the tolerance seen, which way each end of pan and tilt points, whether tilt moves, and each confirmation in Requirement 11.
