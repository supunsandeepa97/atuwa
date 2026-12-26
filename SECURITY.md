# Security

Please don't open a public issue for a security problem. On this repository's **Security** tab, choose **Report a vulnerability**. Say what you found, how to repeat it and which version you used.

Only the latest release gets fixes. This is a small volunteer project, so there is no fixed response time.

## Worth knowing

- Notes are stored unencrypted in `%APPDATA%\Atuwa`. Someone with access to your Windows account can read them. This is by design.
- Google Drive copies are encrypted on your PC with your passphrase. The Google sign-in and backup key are stored sealed by Windows.
- Releases are not code-signed yet. Download only from this repository's Releases page and check the SHA-256.
