# Tuya cloud: what was verified

Checked on 18 November 2026 against the owner's own Tuya cloud project, read-only, from a Mac. These are facts for the story "Tuya devices through the gateway" in the Devices and Bodies epic. No credential, token, device key or full device id is recorded here.

## The project

| Item | Value |
|---|---|
| Platform | Tuya Developer Platform (platform.tuya.com), cloud project |
| Development method | Smart Home (links the owner's Smart Life account) |
| Data center | Western America; API base `https://openapi.tuyaus.com`. Smart Life accounts in Japan are served there. |
| API services enabled | IoT Core, Authorization Token Management, Smart Home Basic Service, Smart Lock Open Service, Device Status Notification, Data Dashboard Service |
| Linked app account | The owner's Smart Life account. Devices added in the app appear in the project with no relinking. |
| Trial | IoT Core trial edition, renewed in the console every few months; it allows one data center. |

## Signing in

`GET /v1.0/token?grant_type=1` with Tuya's HMAC-SHA256 request signature (headers `client_id`, `sign`, `t`, `nonce`, `sign_method`) returned an access token. Business requests add the `access_token` header and include the token in the signed string. Standard library only: `hmac`, `hashlib`, `urllib`.

## Listing devices

`GET /v2.0/cloud/thing/device?page_size=20` listed the project's devices. The response also carries a local key, an address and a location for each device: none of those may leave the gateway, be logged or be sent to Animates.

## The first device: temperature and humidity sensor

| Item | Value |
|---|---|
| Name in Smart Life | T & H Sensor |
| Tuya category | `wsdcg` (temperature and humidity sensor) |
| Model | TH08CBU |
| Power | Battery (it reports `battery_state`) |

Tuya describes the same device in two vocabularies, with different codes:

| Meaning | Standard instruction set (`/v1.0/iot-03/devices/{id}/specification`, `/status`) | Thing model (`/v2.0/cloud/thing/{id}/model`) | Type and scale | Access |
|---|---|---|---|---|
| Temperature | `va_temperature` | `temp_current` | Integer, °C, scale 1 (256 means 25.6 °C) | read |
| Humidity | `va_humidity` | `humidity_value` | Integer, %, scale 0 | read |
| Battery | `battery_state` | `battery_state` | Enum: low, middle, high | read |
| Temperature unit | `temp_unit_convert` | `temp_unit_convert` | Enum: c, f | read and write |

Reading at the time: 25.6 °C, 65 %, battery high. The only command this model accepts is `temp_unit_convert`. It has no actions.

**For the design:** choose one vocabulary for registry entries and use it everywhere. The standard instruction set is the one Tuya documents per category and publishes for commands (`POST /v1.0/iot-03/devices/{id}/commands`); the thing model codes are the device's own data points. Values arrive as integers with a `scale`, so a reading is `value / 10^scale` in the stated unit.
