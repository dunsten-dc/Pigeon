# Pigeon messenger

A private messaging app with email code login. Runs on your own computer or server.

## Try it (test mode, no email needed)

1. Install Node.js 22.13 or newer from https://nodejs.org
2. Open a terminal in this folder and run:

       npm install
       npm start

3. Open http://localhost:3000 and enter any email address. The code appears on screen.
4. To chat with yourself as a second person, open a private/incognito window and use a different email.

Test mode only accepts connections from the same computer.

## Send real emails

1. Copy `.env.example` to `.env`.
2. Fill in your mail server. For Gmail, use `smtp.gmail.com`, port `587`, your address as
   `SMTP_USER`, and an app password (not your normal password) as `SMTP_PASS`.
   App passwords need 2-Step Verification on your Google account.
3. Set `MAIL_FROM`, and list who may join in `ALLOWED_EMAILS`.
4. Run `npm start` again. It prints "Mail server login works." when the settings are right.

## Put it online

Use any host that runs Node or Docker and gives you **HTTPS** and a **persistent disk**.
Set the same values as environment variables, point `DATA_DIR` at the disk, and set
`TRUST_PROXY=1` if the host puts a proxy in front. Login does not work over plain HTTP.
Run one copy of the server only. Back up the `data` folder; it holds everything.

## Login rules

- 6-digit code, valid for 10 minutes, 5 tries per code
- 60 seconds between codes, 5 codes per hour per email, 30 per hour per network address
- Stays logged in for 30 days, or until Log out
- People not in `ALLOWED_EMAILS` get no email, and are not told so

## Privacy

Messages and photos are encrypted in the browser. Each person's key is kept on this server so
they can log in from any device, so whoever runs the server could technically read messages.
Everyone who has joined can see each other's name and "about" text, but not email addresses.
