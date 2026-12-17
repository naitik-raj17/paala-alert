# Paala Alert (पाला अलर्ट)

Paala Alert warns farmers about frost the evening before it happens, with a voice message in Hindi, so they have time to protect the crop. They can lightly irrigate the field, make smoke at the field edge, or cover the nursery.

Farmers don't need an app. They join a Telegram bot once and share their location. In a real launch, the same message would go out as a phone call or an SMS.

Built for **Winter Hacks, Bharat Builds Tour** (WeMakeDevs x AWS Builder Center).

- **Bot:** `https://t.me/<your_bot_username>`
- **Dashboard:** `https://main.<app-id>.amplifyapp.com`
- **Demo video:** `<YouTube link>`

## How it works

1. The farmer sends `/start` and shares their location. They are saved in an area of about 11 km × 11 km (a "grid").
2. At **5:30 PM IST** every day, EventBridge Scheduler runs `frostCheck`. It fetches tonight's forecast **once per grid**, not once per farmer.
3. If frost is likely, **Amazon Polly** makes **one** Hindi voice message (MP3) for that grid and stores it in S3.
4. Every farmer in the grid gets the voice message, with a **✅ समझ गया** ("got it") button.
5. The organiser dashboard shows each area's risk, how many farmers were alerted, and how many tapped "got it".

### Frost rule

| Risk | Tonight's forecast (6 PM to 8 AM) |
|---|---|
| Severe | minimum temperature ≤ 2 °C |
| Risk | minimum ≤ 4 °C, and either cloud cover < 30 % or wind < 8 km/h |
| Safe | anything else: no message is sent |

Weather data comes from [Open-Meteo](https://open-meteo.com/), which is free and needs no API key.

## Architecture

```
Signup (once per farmer)
  Farmer ──location──▶ API Gateway POST /telegram ──▶ Lambda telegram ──▶ DynamoDB Farmers

Every evening (the alert job)
  EventBridge Scheduler 17:30 IST ──▶ Lambda frostCheck ──▶ Open-Meteo (1 call per grid)
        └──▶ Amazon Polly (1 Hindi MP3 per grid) ──▶ S3
        └──▶ DynamoDB Alerts (conditional write: never alert twice) ──▶ Telegram voice + "समझ गया" button

Organiser dashboard
  Amplify Hosting ──▶ API Gateway GET /dashboard, POST /simulate (admin key) ──▶ Lambda api ──▶ DynamoDB
```

| AWS service | What it does in Paala Alert |
|---|---|
| API Gateway (HTTP API) | Public URL for the Telegram webhook and the dashboard API |
| Lambda (Node.js 22) | Three functions: `telegram` (signup and button taps), `frostCheck` (daily alert job) and `api` (dashboard and demo simulate) |
| DynamoDB | Three tables: `Farmers`, `Forecasts`, `Alerts` |
| EventBridge Scheduler | Runs `frostCheck` every day at 5:30 PM Asia/Kolkata |
| Amazon Polly | Turns the Hindi text into a voice message: neural voice Kajal, falling back to Aditi |
| S3 | Stores one voice file per grid per night (deleted after 30 days) |
| Amplify Hosting | Hosts the organiser dashboard |
| SAM | Builds and deploys everything from `template.yaml`; secrets are passed as NoEcho parameters |

### Design choices

- **Work once per grid, send once per farmer.** Each grid gets one forecast call and one Polly synthesis. The MP3 is uploaded to Telegram once, and its `file_id` is reused for everyone else in the grid.
- **No duplicate alerts.** Before sending, the job claims an `Alerts` row (`<gridId>#<date>`, `chatId`) with `attribute_not_exists`. If the job runs twice, or someone presses Simulate twice, nobody gets a second message.
- **Locked-down entry points.** Telegram calls are checked against a secret header, and the dashboard API needs an admin key. No secrets are stored in the code.

## Deploy

Before you start, you need:

- an AWS account (region `ap-south-1`)
- AWS CLI v2, configured
- SAM CLI
- a bot token from [@BotFather](https://t.me/BotFather)

1. Deploy the backend:

   ```bash
   sam build
   sam deploy --guided --stack-name paala-alert --region ap-south-1 --capabilities CAPABILITY_IAM
   ```

   When it asks:
   - **TelegramToken:** your bot token.
   - **WebhookSecret:** 16 or more characters, using only `A-Z a-z 0-9 _ -`.
   - **AdminKey:** any long random string.
   - **PollyRegion:** leave it empty. If Polly reports an unsupported voice, set it to `us-east-1`.

   To make random values for the secret and key: `openssl rand -hex 24`.

2. Connect Telegram to the API:

   ```bash
   TELEGRAM_TOKEN=... WEBHOOK_SECRET=... ./scripts/set-webhook.sh
   ```

3. Publish the dashboard to Amplify Hosting. This prints the public URL.

   ```bash
   ./scripts/deploy-web.sh
   ```

   Open the URL and paste the admin key.

4. Test with a fake cold night:

   ```bash
   sam remote invoke FrostCheckFn --stack-name paala-alert --event '{"forceMinTemp": 1}'
   ```

   Run it a second time: nothing is sent, because the duplicate guard stops it. To test again, delete today's rows from the `Alerts` table.

5. Read the logs:

   ```bash
   sam logs -n FrostCheckFn --stack-name paala-alert --tail
   ```

## Project layout

```
template.yaml        all AWS resources (SAM)
src/shared.mjs       grid, Telegram helper, forecast, frost rule, Polly, alertGrid()
src/telegram.mjs     signup and the "got it" button
src/frostCheck.mjs   daily 5:30 PM alert job
src/api.mjs          dashboard and simulate (admin key)
web/index.html       organiser dashboard (plain HTML and Leaflet)
scripts/             set-webhook.sh, deploy-web.sh
```

## What's next

- Phone calls and SMS for farmers without smartphones
- More Indian languages
- Crop-specific advice

## AI tools used

- Claude (planning and code help)
