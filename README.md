# 🔑 CtPassStore

A ChurchTools Secondary Password Extension and Management Backend

## 📖 About this Project
This project takes a step forward in positioning ChurchTools as a central authentication and authorization entity for church and community IT systems. It introduces the concept of a **secondary password** in ChurchTools. Modern IT systems often use secondary passwords to separate core account credentials from those needed for specific - often external - services, reducing the risk of exposing the primary login. This layered approach enhances security by ensuring that even if a secondary password is compromised, the main account remains protected.
Secondary passwords are (amongst other reasons) designed for systems that require access to a cleartext password (e.g., challenge‑response authentication procedures).

CtPassStore provides an extension to ChurchTools that allows every user to have an individual, securely protected secondary password. This secondary password can then be used in:

- 📡 **RADIUS servers** for ChurchTools-based WiFi authentication (see [ct-radius project](https://github.com/lub90/ct-radius))  
- 🔐 **VPN connections** with ChurchTools-based rights management (project draft based on [strongSwan](https://strongswan.org/))  
- 📂 **Samba integration** for ChurchTools-based network drive and shared folder management (project to be started)  
- 🗂️ **LDAP services** using secondary, NT-hashed passwords (project to be started) 
- ➕ **And many more...**  

## 🚀 Features of CtPassStore

- 🖥️ **Integrated GUI** within ChurchTools: users set, replace or delete their own secondary password, on a computer or a phone, in German or English.
- 🔐 **Security by design:** secondary passwords are encrypted with RSA (key of at least 4096 bits, OAEP padding, SHA‑256) before they are stored. The private key is never stored in ChurchTools or in the PHP backend, so neither of them can read a stored password.
- 🔗 **Integration of external IT systems** into ChurchTools' user and rights management through a [REST API](./backend/docs/api.md) that hands out the encrypted passwords. Systems such as [ct‑radius](https://github.com/lub90/ct-radius) authenticate with their own key and decrypt the passwords locally.
- 🧑‍💼 **Administration in ChurchTools:** the extension's admins (members of a ChurchTools group) set or delete other people's passwords and see the settings read-only. The operator, a ChurchTools super admin, changes the password rules (minimum length is 12 characters; whether users may choose their own password or get a generated one; whether the primary ChurchTools password is required to change it), the texts, the admin group and the machine clients that may fetch passwords.
- 🛠️ **Setup assistant, backup and restore** in the extension: a ChurchTools super admin sets everything up in ChurchTools and connects the backend without copying a secret.

## ⚙️ Setup

### Prerequisites
- A running ChurchTools instance with extensions enabled and a super admin to run the setup
- Web hosting for the PHP backend (PHP 8.3 or newer, HTTPS, upload access by SFTP (or FTPS) is enough)

### CtPassStore Components

CtPassStore consists of:
- A **ChurchTools extension** where users manage their secondary password, admins manage other people's passwords, and the operator manages the settings and the machine clients.
- A **PHP backend** that encrypts the passwords and serves them to authorized people and external systems, which a ChurchTools extension cannot do on its own. It runs on ordinary web hosting; no separate server or complicated setup is required.

### Setup Procedure
> **Version 0.1.0 is not released yet.** The release waits for ct-radius; until then there are no release downloads. See the CHANGELOGs of the [extension](./extension/CHANGELOG.md) and the [backend](./backend/CHANGELOG.md).

Everything from the download to the first password is in the [setup guide](./docs/setup.md): upload the extension to ChurchTools, upload the backend by SFTP (or FTPS), then run the extension's setup assistant. Updates, backups and moving the backend are in the [operations guide](./backend/docs/operations.md). The rules that keep an installation safe, for the operator and the admins, are in [What operators need to know](./docs/operator-guide.md).

Install backend and extension with the same first two version numbers (e.g. backend `0.1.x` with extension `0.1.x`; see [versioning](./docs/specs/versioning.md)).

### Using CtPassStore
The [user guide](./extension/docs/user-guide.md) shows the extension's pages for users and admins, on a computer and on a phone, and explains why everyone who can change the backend address (normally only the super admin who ran the setup) must be as trustworthy as your ChurchTools administrators. Backend settings are in the [configuration guide](./backend/docs/configuration.md).

## 🧩 CtPassStore Architecture

- The **CtPassStore extension** provides the user interface in ChurchTools.
- The **PHP backend** checks who is asking, encrypts passwords and stores only the encrypted passwords in the extension's key‑value store in ChurchTools.

How the parts fit together and why is described in the [architecture overview](./docs/architecture.md); the risks considered are in the [threat model](./docs/threat-model.md).

### 🔄 Password Lifecycle

1. A user opens the CtPassStore extension in ChurchTools.
   - Depending on the settings, users choose their own password or get a generated one.
   - Depending on the settings, the user's primary ChurchTools password is required to set or delete the password.
2. The extension sends the request to the PHP backend, which **asymmetrically encrypts** the password with the public key (a generated password is shown to the user once, after it is stored).
3. The backend stores the encrypted password in ChurchTools' key‑value store.
4. An external IT system registered as a machine client authenticates against the backend's [REST API](./backend/docs/api.md), fetches the encrypted password and decrypts it with its private key.

### 🔒 Encryption Details

- **Algorithm:** RSA
- **Key size:** at least 4096 bits
- **Padding:** OAEP
- **Hash function:** SHA‑256

The **private key is never stored in ChurchTools or in the PHP backend**; the setup assistant generates it in the operator's browser and offers it as a download together with a password that is shown once. Even if ChurchTools or the backend were compromised, the stored passwords could not be decrypted. (A compromised backend, or a `backendUrl` redirected to another server, still sees the passwords that are set while it is compromised.) Only the external systems holding the private key can read the cleartext secondary password.

## 🤝 Contribution

We welcome contributions of all kinds!  
If you’ve discovered a bug, have an idea for improvement, or already prepared a fix, feel free to get involved.  

You can reach out and share your feedback or code either through:  
- [GitHub](https://github.com/lub90/)  
- [ChurchTools Forum](https://forum.church.tools/user/lubl)  

Together we can make this project stronger.

To contribute code or documentation, start with [`CONTRIBUTING.md`](CONTRIBUTING.md). Please report security problems privately, as [`SECURITY.md`](SECURITY.md) describes.

## 📜 License

This project is licensed under the [MIT License](https://opensource.org/licenses/MIT). See [LICENSE](LICENSE) file for further information.

## 🙌 Credits

Developed by Lukas with love for automation, SSO, and ChurchTools integration. Challenged, tested and companioned by Microsoft Copilot and Claude 🤝.


