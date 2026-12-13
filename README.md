# HomeOn Connect

Homebridge platform plugin for an owner who wants to grant a visitor access to specific lights, climate controls and readings from HomeOn on iPhone or iPad. This first version runs on your own bridge computer. It has no hosted control service or remote access. The ordinary Apple Home dashboard doesn't require the plugin.

## Before you install

Use a trusted private IPv4 LAN, a reserved address for the bridge host, Node 22.12+ and OpenSSL on the service PATH. Test with a spare Homebridge installation and one noncritical light first. Keep the bridge and UI private. Do not forward a port, reuse personal account passwords or disable two-factor authentication. Guest phones need to reach the plugin over Wi-Fi. Limit the plugin port to your intended LAN in your firewall. The plugin does not isolate guests from other services on the same network.

Use one or both device sources.

- **Local Homebridge UI** reads its authenticated accessory API on the same computer at 127.0.0.1. Set HOMEON_UI_USER and HOMEON_UI_PASSWORD in the Homebridge service environment using a dedicated least-privilege account. Select useUI only if the existing UI already controls the intended accessories. The UI adapter supports local HTTP and password login. It cannot access accessories hidden from that API, Matter-only services, or a login requiring a second factor. Do not weaken security to enable it. Read [Homebridge's warning about UI accessory control](https://github.com/homebridge/homebridge-config-ui-x/wiki/Enabling-Accessory-Control). All plugins in the same process can access its environment. Consider an isolated child process.
- **Sensibo** uses the [vendor API](https://support.sensibo.com/api/). Set HOMEON_SENSIBO_KEY on the host and enter the individual pod IDs, names and rooms in the plugin settings. Requires internet service to reach Sensibo. Supports power and integer Celsius targets where available. Avoid listing a unit twice.

No Apple Home data, HomeKit codes or Homebridge administrator keys are taken from the phone. The adapter supports light bulbs, thermostats, heater/coolers and temperature or humidity sensors. It excludes generic switches, outlets, cameras, scenes, locks and security systems. Confirm what a device actually operates before sharing it. Plugin labels and service types can be misleading.

## Install from GitHub

This is a source release, pending field testing. In your Homebridge Node environment, install the package with the same prefix as your other plugins.

```sh
npm install -g https://github.com/CHASEONX/homebridge-homeon-connect/archive/refs/heads/main.tar.gz
```

Review the source before installing and pin a reviewed commit for repeatable deployments. Configure the plugin in Homebridge UI or add a platform entry like the example below to your existing platforms list. Replace the address with this computer's private address. The optional rooms dictionary maps Homebridge UI service uniqueId values to custom room names.

```json
{
  "platform": "HomeOnConnect",
  "name": "Cedar House",
  "address": "192.168.1.25",
  "port": 48931,
  "useUI": true,
  "uiPort": 8581,
  "rooms": {},
  "sensibo": []
}
```

After saving, restart your test bridge. In a private terminal on the host, run the following as the Homebridge service user, substituting your actual storage directory.

```sh
homeon-pair /path/to/homebridge/storage
```

1. On your own device choose **Set up my residence → Homebridge only** or **Settings → Link HomeOn Connect** in a mixed home. Scan the owner code or paste the entire line beginning with HO1. This code grants management access. Never send it to guests. Only one phone manages a bridge. Claiming a new owner code replaces the old manager. Approved guest grants remain until revoked. New owner pairing cancels pending invitations and approval requests.
2. In **Settings → Invitations and guests**, select **Invite a guest**. Start with one read-only device. Set the access period and share the invitation privately. Both kinds of codes expire after 15 minutes. Guest invitations expire on bridge restart too.
3. The guest chooses **Join as a guest** on the same network. Close the invitation and match the six digits on both devices before approval. Verify control, pause and revocation. A scheduled guest must wait until the start time. No guest can add another guest.
4. Revoke unused invitations, pending requests or unwanted guests on the manager phone. Removing a home locally only deletes that phone’s local link. Re-pair if the host address or pinned certificate changes.

## Security and operation

The plugin binds to the specified LAN address and uses a self-signed TLS certificate. Pairing transfers its SHA-256 fingerprint out of band. Keep the homeon directory in the Homebridge storage folder private. It contains the TLS key, endpoint, setup ticket digest, guest names, permissions, dates and digests of device credentials. Protect backups too. Phones store their own credential in Keychain. Never post setup output, credentials, certificates or real device inventories in issues. Disable the plugin before replacing a key or retiring a bridge. Generate new owner credentials and review guest grants after recovery.

Control requests are checked on the bridge. Revocation stops future requests. It cannot recall operations already sent. The plugin does not override vendor access or Apple Home permissions. If HomeOn shows no devices, confirm the bridge is awake, the phone has Local Network permission, the UI can already control those devices and the service environment is configured. A guest Wi-Fi network with client isolation may block connections.

Run `node --test test.js` with Node 22.12+ and OpenSSL. Tests use temporary files, private fixture credentials, and loopback only. A passing suite does not certify physical accessory compatibility. See [HomeOn support](https://chase-on.com/pages/homeon-support) and the [privacy notice](https://chase-on.com/pages/homeon-privacy-policy).
