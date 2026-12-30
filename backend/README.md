# 🗄️ CtPassStore PHP Backend

## 📖 About this Part
The PHP backend of [CtPassStore](../README.md). It encrypts secondary passwords with a public key, stores only the encrypted passwords in ChurchTools' key‑value store and hands them to the person, to admins and to registered machine clients such as [ct‑radius](https://github.com/wirsindcgks/ct-radius). It never holds the private key and cannot decrypt a stored password. It runs on ordinary PHP web hosting (Slim); no separate server is needed.

## 🚀 Features

- 🔐 Encrypts passwords with RSA (OAEP, SHA‑256) and stores only the ciphertext.
- 🔑 Users log in with their ChurchTools account (OAuth); machine clients sign every request with their own key.
- 🧰 A REST API with problem-details errors, rate limits for wrong primary passwords and for requests per address.
- 🩺 A self-check for admins, and an optional cleanup of the entries of deleted and archived persons.

## ⚙️ Install
Setting up the backend is tied to configuring the extension in ChurchTools; follow the [setup guide](../docs/setup.md).

## 🛠️ Operate
- [Operations](./docs/operations.md): updates, reconnecting, backup, moving the backend, cleanup.
- [Configuration](./docs/configuration.md): the backend's settings.
- [API](./docs/api.md): routes, authentication, limits.
- [Problems](./docs/problems.md): the error types and what to do about them.

## 📋 Changes
See the [CHANGELOG](./CHANGELOG.md). Backend and extension are versioned together, see [versioning](../docs/specs/versioning.md).

## 🤝 Contributing
See [`CONTRIBUTING.md`](../CONTRIBUTING.md) and the [development guide](./docs/development.md).

## 📜 License
[MIT License](../LICENSE).
