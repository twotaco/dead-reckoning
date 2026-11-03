# Narrow hardware probes

These scripts are disposable viability checks, not production adapters. They retain only sanitized capability findings. Private credentials and addresses must be supplied through the environment and must never be committed or passed as command-line arguments.

## Roomba 960 local viability

The probe checks two capabilities independently:

- `local.telemetry.robot-state`: one local robot-state read;
- `local.action.bounded-start-stop`: one supervised start, a hard 1–10 second timer, one stop attempt, and direct human observation.

The action probe uses a narrow MQTT client for the local protocol documented by the unofficial `dorita980` project; it does not include the project's broader cloud/API SDK. That project documents Roomba 960 support and local state/start/stop behavior, but firmware changes may break compatibility. See the [dorita980 documentation](https://github.com/stleusc/dorita980). Content was rephrased for compliance with licensing restrictions.

### Safe dry run

With no credentials, this records both capabilities as `Unverified` and performs no network or device I/O:

```sh
npm run probe:roomba960 -- --mode=both --output=../../artifacts/capability-manifest/roomba-960.json
```

### Telemetry-only check

Set private values in the current shell or an ignored local secret manager:

```sh
ROOMBA_BLID='...' ROOMBA_PASSWORD='...' ROOMBA_IP='...' \
  npm run probe:roomba960 -- --mode=telemetry --output=../../artifacts/capability-manifest/roomba-960.json
```

The manifest keeps only allowlisted scalar state and field names. It does not retain credentials, the private address, raw robot state, or SDK error messages.

### Supervised bounded command check

Place the confirmed Roomba 960 in a clear area. Keep a hand at its physical controls. The exact approval duration must match the command duration. Ctrl-C or SIGTERM causes one best-effort stop and disconnect. If software stop is not confirmed, stop the device physically. The probe never retries a start command.

```sh
ROOMBA_BLID='...' ROOMBA_PASSWORD='...' ROOMBA_IP='...' \
  npm run probe:roomba960 -- \
  --mode=command \
  --duration-seconds=5 \
  --approve-bounded-start=5 \
  --confirm-device-model=roomba-960 \
  --supervisor-present \
  --area-clear \
  --output=../../artifacts/capability-manifest/roomba-960.json
```

After stop returns, an interactive terminal asks whether the supervisor directly observed matching physical motion. A returned command or device acknowledgment without that observation remains `Unverified`. A non-interactive run cannot claim an observed physical result and therefore remains `Unverified` even if start and stop return.

Do not run the command probe while a cleaning mission is active, when the area is not clear, or without immediate access to the physical stop control.

## Owned smart-light or switch fallback

This narrow fallback targets one owned Home Assistant `light.*` or `switch.*` entity. It permits only one bounded `turn_on`, followed by one `turn_off` cleanup attempt. It never retries either command. A physically present supervisor must have an immediate manual stop and must directly observe the device turn on and off before the capability can be marked `Available`. Home Assistant responses alone are not outcome evidence.

With no private configuration, this command performs no network or device I/O and writes an honest `Unverified` finding:

```sh
npm run probe:smart-device -- --output=../../artifacts/capability-manifest/owned-smart-device.json
```

For a supervised check, use a dedicated least-privilege Home Assistant token and an exact owned entity. Keep a hand on the physical control or Home Assistant manual control. The approved duration must exactly match the requested duration and is hard-limited to 1–10 seconds:

```sh
SMART_DEVICE_HOME_ASSISTANT_URL='http://PRIVATE_HOME_ASSISTANT_HOST:8123' \
SMART_DEVICE_HOME_ASSISTANT_TOKEN='...' \
SMART_DEVICE_HOME_ASSISTANT_ENTITY_ID='light.owned_light' \
  npm run probe:smart-device -- \
  --duration-seconds=5 \
  --approve-bounded-on=5 \
  --confirm-owned-smart-device \
  --supervisor-present \
  --manual-stop-ready \
  --output=../../artifacts/capability-manifest/owned-smart-device.json
```

Ctrl-C or SIGTERM interrupts the bounded wait and causes one best-effort `turn_off` request. If software stop is not confirmed, stop the device manually. Do not repeat the command to discover its state. A non-interactive run cannot record direct physical observation and therefore remains `Unverified` even when both service requests return.

The manifest contains no Home Assistant URL, host, token, entity ID, raw response, or raw error. This probe does not claim electrical-load safety, protocol repeatability, or support for any capability beyond the directly observed bounded transition.

## Environment Gateway host baseline

The host baseline emits a JSON Capability Manifest for the Node.js runtime, one credential-free outbound HTTPS exchange, one optional private local TCP target, and restart-marker recovery:

```sh
npm run probe:host
```

The first run persists a private marker and reports restart recovery as `Unverified`. Run the command again in a new process to verify recovery. Configure a local reachability target privately when needed:

```sh
DR_PROBE_LOCAL_TCP_URL='tcp://LOCAL_HOST:PORT' npm run probe:host
```

Optional variables are `DR_PROBE_OUTBOUND_HTTPS_URL` (defaults to `https://example.com/`), `DR_PROBE_TIMEOUT_MS` (100–60000 ms), and `DR_PROBE_RESTART_STATE_FILE`. The manifest never emits endpoint or target addresses, interface names, hostnames, credentials, state paths, or raw transport errors. A successful TCP connection confirms only reachability; it does not promote a device protocol or action capability to Available.

## Tapo C520WS frame observation

This narrow probe uses the installed `ffmpeg` executable to capture one JPEG frame over RTSP, closes that process, and performs one declared fresh-connection capture to check immediate reconnect behavior. It does not subscribe to ONVIF events or send PTZ commands. Those capabilities always receive separate `Unverified` findings.

With no private camera configuration, the command performs no network I/O and records an honest `Unverified` result:

```sh
npm run probe:tapo-c520ws -- --output=../../artifacts/capability-manifest/tapo-c520ws.json
```

To perform the owned-camera check, create a dedicated Tapo camera account, enable the camera's RTSP path, and supply its full private URL only through the environment:

```sh
TAPO_C520WS_RTSP_URL='rtsp://CAMERA_ACCOUNT:CAMERA_PASSWORD@PRIVATE_HOST:554/stream1' \
  npm run probe:tapo-c520ws -- --output=../../artifacts/capability-manifest/tapo-c520ws.json
```

The check has a 10-second timeout per capture, a 10 MiB frame limit, no background loop, and no automatic retry beyond the explicitly reported initial and reconnect captures. Ctrl-C aborts the active capture. Because ordinary RTSP frame decoding does not establish a trustworthy wall-clock capture timestamp, the manifest records source time as `Unavailable` and records receive timing separately.

Captured image bytes, endpoint details, credentials, raw ffmpeg diagnostics, and installation details are never written to the manifest. The output retains only JPEG byte count, SHA-256 digest, receive timestamps, and duration. The private RTSP URL is necessarily supplied to the local ffmpeg child process for the bounded capture and may be visible to other privileged users inspecting that host's process table while the check runs; use a dedicated least-privilege camera account and run only on a trusted host.
