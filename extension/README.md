# 🔑 CtPassStore Extension

## 📖 About this Part
The ChurchTools extension of [CtPassStore](../README.md). It gives every user a place in ChurchTools to manage their secondary password, and gives admins the pages to manage other people's passwords. The operator (a ChurchTools super admin) also gets the pages for the password rules and the machine clients that may fetch passwords. The passwords themselves are encrypted and stored by the [PHP backend](../backend/README.md).

## 🚀 Features

- 🖥️ One card for your own password; works on a computer and on a phone, in light and dark mode, in German and English.
- 🧑‍💼 Admins (a ChurchTools group) set or delete other people's passwords and see the settings read-only. The operator (a super admin) changes the settings: password rules, texts, access (admin group, machine clients), and sees the backend status with a self-test.
- 🛠️ A setup assistant for the operator (a super admin), and backup and restore of the settings.

## ⚙️ Install
Follow the [setup guide](../docs/setup.md): upload the extension to ChurchTools and the backend to your web hosting, then run the setup assistant.

## 🛠️ Use
The [user guide](./docs/user-guide.md) shows every page for users and admins.

## 📋 Changes
See the [CHANGELOG](./CHANGELOG.md). Backend and extension are versioned together, see [versioning](../docs/specs/versioning.md).

## 🤝 Contributing
See [`CONTRIBUTING.md`](../CONTRIBUTING.md) and the [development guide](./docs/development.md).

## 📜 License
[MIT License](../LICENSE).
