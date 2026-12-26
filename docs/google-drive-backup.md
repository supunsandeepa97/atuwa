# Setting up Google Drive backup

> **There is an easier way.** If Google Drive for desktop is on your PC, use a [backup folder](backup-folder.md) inside it: no Google Cloud project, the same encryption. This page is for backing up without Google's desktop app.

Atuwa has no Google account of its own and no server. To back up to **your** Google Drive, you create a small "OAuth client" in **your own** Google Cloud project, once, and paste its two codes into Atuwa. It takes about 10 minutes. Nobody else ever sees the codes or the backups.

Checked against Google's pages on 30 Nov 2026 (links at the end). Google renames console menus from time to time; if a name below differs, look for the nearest match.

## What you will end up with

- A Google Cloud project, for example "Atuwa backup", owned by your Google account.
- The **Google Drive API** switched on in it.
- A consent screen of type **External**, with you as a **test user** (and later, ideally, **In production**: see step 8).
- An OAuth client of type **Desktop app**. Its **Client ID** and **Client secret** go into Atuwa.

Atuwa asks Google for one permission only: `drive.appdata`, "its own configuration data in your Google Drive". It can see and change only its own hidden folder, never your other Drive files. Google lists this scope as **non-sensitive**.

## Step by step

### 1. Open the console with your own account
1. Go to <https://console.cloud.google.com/> and sign in with the Google account whose Drive should hold the backups.
2. Accept the terms if this is your first time there.

### 2. Make a project
1. Click the project picker at the top left (next to "Google Cloud"), then **New project**.
2. Project name: `Atuwa backup`. Leave Organization as "No organization".
3. Click **Create**, then select the new project in the picker. Check its name is shown at the top.

### 3. Switch on the Google Drive API
1. Open <https://console.cloud.google.com/flows/enableapi?apiid=drive.googleapis.com>. Make sure "Atuwa backup" is the selected project.
2. Click **Next**, then **Enable**.
   - Another way: Menu (☰), **APIs & Services**, **Library**, search "Google Drive API", open it, then **Enable**.

### 4. Set up the consent screen (Google Auth platform)
1. Menu (☰), **Google Auth platform**, **Branding**.
2. If it says "Google Auth platform not configured yet", click **Get started**, then fill in:
   1. **App information.** App name: `Atuwa`. User support email: your email. Click **Next**.
   2. **Audience.** Choose **External**, then **Next**.
   3. **Contact information.** Your email, then **Next**.
   4. **Finish.** Tick to agree to the Google API Services User Data Policy, click **Continue**, then **Create**.

### 5. Add the one scope (optional, but it keeps the consent screen honest)
1. **Google Auth platform**, **Data Access**, **Add or remove scopes**.
2. In the filter box type `drive.appdata`, then tick `.../auth/drive.appdata`.
3. Click **Update**, then **Save**.

### 6. Add yourself as a test user
1. **Google Auth platform**, **Audience**.
2. Under **Test users**, click **Add users**.
3. Type your Gmail address, then click **Save**.

### 7. Create the Desktop OAuth client
1. **Google Auth platform**, **Clients**, **Create client**.
2. Application type: **Desktop app**. Name: `Atuwa desktop`.
3. Click **Create**. A window shows the **Client ID** (it ends in `.apps.googleusercontent.com`) and the **Client secret**.
4. Copy both now. You can also click **Download JSON** and keep that file somewhere private.

Google says a desktop app's client secret cannot really be kept secret. Still, treat it like a password: don't post it or email it. Atuwa stores it sealed by your system, not in plain text.

### 8. Avoid reconnecting every week (recommended)

> ⚠️ While the consent screen's publishing status is **Testing**, Google lets a sign-in last only **7 days**. Google's words: an app with "external user type and a publishing status of "Testing" is issued a refresh token expiring in 7 days". After that, Atuwa shows "Google refused the saved sign-in. Press Connect to sign in again." Pressing **Connect** fixes it for another 7 days. Your backups and passphrase are not affected.

To stop this:

1. **Google Auth platform**, **Audience**, **Publish app**.
2. Confirm. The publishing status becomes **In production**.

What Google requires for that:

- **Verification is not mandatory.** Atuwa uses only a non-sensitive scope, and Google says that in this case "it is not mandatory for your app to complete the app verification process".
- **Brand verification is optional.** It is a lighter check you only need if you want your app name and logo shown on the sign-in screen.
- **No unverified-app warning.** Google shows its "unverified app" warning only for sensitive or restricted scopes, so you should not see it.

You can publish straight away, or stay in Testing and reconnect weekly. Either works.

### 9. Connect Atuwa
1. In Atuwa, open **Settings** (Ctrl+,), then **Backups**, and scroll to **Google Drive (advanced)**.
2. Paste the **Client ID** and the **Client secret**, then click **Save**.
3. Click **Connect**. Your normal web browser opens Google's sign-in page.
   - Atuwa never shows Google's page inside its own window.
4. Choose your account and allow "See, create, and delete its own configuration data in your Google Drive".
   - If Google warns that the app is not verified, it is your own app: click **Continue**.
   - The browser then says "Signed in. You can close this tab and go back to Atuwa."
5. Back in Atuwa: "Connected as <your email>".
6. **Set a backup passphrase**, typed twice, at least 8 characters.

> ⚠️ **Write the passphrase down somewhere safe.** Every copy is encrypted on your PC before it leaves. If the passphrase is lost, nobody can open the copies in Google Drive: not you, not Google, not anyone. Your notes on this PC are not affected.

From then on:
- Atuwa uploads a copy after its daily backup.
- It keeps the newest 14 copies in Drive.
- It shows the last upload time and any problem in Settings, Backups.

## On a new PC

1. Install Atuwa and start it (it opens empty).
2. Go to Settings, Backups, Google Drive. Paste the same Client ID and Client secret, then click **Connect**.
3. Type **the same passphrase** and click **Unlock**.
4. Click **Restore from Drive**, pick a copy (newest first, with dates and sizes), then click **Restore**. Atuwa makes a local safety copy first, then swaps in the restored notes and their attached files.

## Seeing or deleting the copies in Drive

The copies live in Drive's hidden app-data folder, so they don't show in your file list. To see how much space they use, or to delete them all:
1. Open Google Drive on the web.
2. Click the gear icon, **Settings**, **Manage apps**, then find **Atuwa**.
3. Use **Options**, **Delete hidden app data**.

**Disconnect** in Atuwa does not delete them, on purpose: you can connect again later or restore on another PC.

## If something goes wrong

| Atuwa says | What to do |
|---|---|
| Google did not accept the client ID or client secret | Copy both again from **Google Auth platform**, **Clients**, **Atuwa desktop**. |
| Google refused the saved sign-in. Press Connect | Normal every 7 days while in Testing (step 8). Press **Connect**. |
| Sign-in was cancelled in the browser | You clicked Cancel on Google's page. Press **Connect** again. |
| No connection to Google Drive. The app will try again later | You are offline. Nothing to do: it tries again in 15 minutes, then hourly, and at the next start. |
| That passphrase does not open the backups in this Google Drive | Type the passphrase you set the first time (letters and capitals must match). |
| Access blocked / "app has not completed the Google verification process" | You are not in the test users list (step 6), or you signed in with another account. |

## Google's pages used (read 30 November 2026)

- Drive scopes, `drive.appdata` non-sensitive: <https://developers.google.com/workspace/drive/api/guides/appdata> and <https://developers.google.com/workspace/drive/api/guides/api-specific-auth>
- Desktop apps, loopback redirect, PKCE: <https://developers.google.com/identity/protocols/oauth2/native-app>
- 7-day refresh tokens in Testing: <https://developers.google.com/identity/protocols/oauth2> (section "Refresh token expiration")
- Verification not mandatory for non-sensitive scopes, brand verification: <https://support.google.com/cloud/answer/13463073>
- Publishing status, test users, Publish app: <https://support.google.com/cloud/answer/15549945>
- Consent screen menus (Branding, Audience, Data Access, Clients): <https://developers.google.com/workspace/guides/configure-oauth-consent>
