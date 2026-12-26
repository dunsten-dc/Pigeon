# Pigeon messenger

A private messaging app. GitHub Pages hosts the page; Supabase does login, messages, photos and live updates.

## 1. Supabase

1. Create a free project at https://supabase.com. Choose the region closest to you.
2. Open **SQL Editor**, paste all of `setup.sql`, press **Run**.
3. In a new query, add the people who may join, starting with yourself:

       insert into public.allowed_emails values ('you@gmail.com'), ('friend@gmail.com');

   Do this in Supabase only. Do not save the emails in this public repo.

## 2. Login emails

Supabase's own mail service only sends to your project team, so connect your mailbox.

1. Google account: turn on 2-Step Verification, then create an app password at
   https://myaccount.google.com/apppasswords
2. Supabase > **Authentication > Emails > SMTP Settings**, turn on custom SMTP:
   - Sender email and Username: your Gmail address. Sender name: Pigeon
   - Host: `smtp.gmail.com`   Port: `587`
   - Password: the app password
3. **Authentication > Emails > Templates**: replace the body of BOTH "Confirm signup" and
   "Magic Link" with this, and save each one:

       <h2>Your Pigeon login code</h2>
       <p style="font-size:28px"><b>{{ .Token }}</b></p>
       <p>Don't share this code. If you didn't ask for it, ignore this email.</p>

4. Keep **Confirm email** switched on under Authentication > Sign In / Providers > Email.

## 3. Connect the app

Open `config.js` on GitHub, press the pencil, and paste your project URL and **publishable** key
(older projects call it the `anon` key). Both are safe to be public.
Never put a `secret` or `service_role` key there.

## 4. Turn on GitHub Pages

Repo **Settings > Pages > Deploy from a branch > main, / (root) > Save**.
After a few minutes the app is at `https://<your-github-name>.github.io/<repo-name>/`.

## Good to know

- Messages and photos are encrypted in the browser. Each person's key is stored in Supabase so they
  can log in on any device, so whoever controls the Supabase project could technically read messages.
- Members can see each other's name and "about" text, not their email address.
- Free Supabase projects pause after a week without use. Press Restore in the dashboard to wake it.
- To remove someone: `delete from public.allowed_emails where email = 'friend@gmail.com';`
