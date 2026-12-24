# Car wash booking

- `/` is the page customers use to book, follow and cancel a wash.
- `/admin` is the washer's page: jobs, prices, settings.

## Run it

Needs Node.js 22.13 or later. There is nothing to install.

```bash
ADMIN_PASSWORD='choose-a-long-password' npm start
```

Open http://localhost:3000/admin, then set your business name, phone, currency, **time zone**, hours and prices. The starting prices are examples.

## Put it online

Use any host that runs a Dockerfile and gives you a **persistent disk or volume**. Without one, bookings are lost at each restart.

1. Mount the disk at `/data`.
2. Set `ADMIN_PASSWORD`.
3. Set `TRUST_PROXY=1` if the host puts its own HTTPS proxy in front of the app (most do). Leave it unset otherwise.
4. Run one instance only. Bookings are kept in one SQLite file, `/data/carwash.db`. Back that file up.

### Railway

1. New project, from this GitHub repository. Railway finds the Dockerfile.
2. Add a volume to the service with mount path `/data`.
3. Add the variables `ADMIN_PASSWORD` and `TRUST_PROXY=1`, then deploy.
4. In the service's Settings, under Networking, generate a domain.

| Variable | Meaning | Default |
| --- | --- | --- |
| `ADMIN_PASSWORD` | Washer page password | Random, printed at each start |
| `STRIPE_SECRET_KEY` | Turns on online card payment | off, cash only |
| `PORT` | Port to listen on | 3000 (8080 in Docker) |
| `DATA_DIR` | Folder for the database | `./data` (`/data` in Docker) |
| `TRUST_PROXY` | `1` when behind an HTTPS proxy | off |

## Payment

Customers choose cash or, when `STRIPE_SECRET_KEY` is set, online payment on Stripe's checkout page: card, Apple Pay or Google Pay. Stripe shows the wallet buttons on devices that have one set up, as long as the wallets are on in your Stripe payment method settings. An unpaid card booking is released after about 30 minutes. Refund cancelled jobs from your Stripe dashboard. No webhook is needed.

For bank transfer, enter your account on the washer page under Settings. Customers who choose it see the details after booking, and you mark the job as paid once the money arrives.

## Install it on a phone

Needs the app to be online over HTTPS first. Open the link, then:

- Android: tap **Install app**, or the browser menu, then **Add to Home screen**.
- iPhone: in Safari, tap **Share**, then **Add to Home Screen**.

Install from `/` for the customer app and from `/admin` for the washer app.

## Not included

Text or email alerts, and automatic refunds. The washer page checks for new jobs every 15 seconds while it is open.

## Test

```bash
npm test
```
