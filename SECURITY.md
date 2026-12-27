# Security

Please don't open a public issue for a security problem. On this repository's **Security** tab, choose **Report a vulnerability**. Say what you found, how to repeat it and which version you used.

Only the latest release gets fixes. This is a small volunteer project, so there is no fixed response time.

## Worth knowing

- Notes are stored unencrypted in [a folder of your user account](README.md#where-your-notes-are). Someone with access to that account can read them. This is by design.
- Copies in a backup folder or in Google Drive are encrypted on your computer with your passphrase. The Google sign-in and backup key are stored sealed by the system: Windows data protection, the Mac keychain, or a Linux keyring. Linux without a keyring cannot use these backups.
- A web bookmark makes the app read the address you give it. Addresses on your own network are refused, but a hostile site that changes its DNS answer at the right moment could get past that check. Only bookmark sites you trust.
- Exported files are not encrypted. They hold everything on the pages you chose.
- Page history keeps text you removed from a page. Clear history in the page history window deletes it; backups made before still hold it.
- Releases are not code-signed with a paid certificate yet, and the Mac version is not notarized by Apple. Download only from this repository's Releases page and check the SHA-256.
