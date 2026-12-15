# HomeOn Connect

Homebridge platform plugin for sharing HomeOn profiles between trusted iPhones and iPads and granting visitors limited access to lights, climate controls and readings. It runs on your own bridge computer. It has no hosted control service or remote access. The ordinary Apple Home dashboard doesn't require the plugin.

## Before you install

Use a trusted private IPv4 LAN, a reserved address for the bridge host, Node 22.12+ and OpenSSL on the service PATH. Test with a spare Homebridge installation and one noncritical light first. Keep the bridge and UI private. Do not forward a port, reuse personal account passwords or disable two-factor authentication. Guest phones need to reach the plugin over Wi-Fi. Limit the plugin port to your intended LAN in your firewall. The plugin does not isolate guests from other services on the same network.

For profile sync alone, leave both accessory sources off. To enable accessory controls and guest invitations, use one or both sources.

- **Local Homebridge UI** reads its authenticated accessory API on the same computer at 127.0.0.1. Set HOMEON_UI_USER and HOMEON_UI_PASSWORD in the Homebridge service environment using a dedicated least-privilege account. Select useUI only if the existing UI already controls the intended accessories. The UI adapter supports local HTTP and password login. It cannot access accessories hidden from that API, Matter-only services, or a login requiring a second factor. Do not weaken security to enable it. Read [Homebridge's warning about UI accessory control](https://github.com/homebridge/homebridge-config-ui-x/wiki/Enabling-Accessory-Control). All plugins in the same process can access its environment. Consider an isolated child process.
- **Sensibo** uses the [vendor API](https://support.sensibo.com/api/). Set HOMEON_SENSIBO_KEY on the host and enter the individual pod IDs, names and rooms in the plugin settings. Requires internet service to reach Sensibo. Supports power and integer Celsius targets where available. Avoid listing a unit twice.

The plugin never needs a HomeKit code or a Homebridge administrator key from the phone. Device sharing stores an encrypted settings snapshot with Apple Home and accessory references. The adapter supports light bulbs, thermostats, heater/coolers and temperature or humidity sensors. It excludes generic switches, outlets, cameras, scenes, locks and security systems. Confirm what a device actually operates before sharing it. Plugin labels and service types can be misleading.

### Color lights

With version 0.2.1 or later, owners and linked devices can change hue, saturation and white temperature on Homebridge lights that expose those controls. The adapter checks the reported range and step before each write. White temperature needs explicit bounds or allowed values. Guest actions remain limited to the existing grants for power and brightness.

## Install from GitHub

Download [HomeOn Connect 0.2.2](https://raw.githubusercontent.com/CHASEONX/homebridge-homeon-connect/main/releases/homebridge-homeon-connect-0.2.2.tgz) and its [SHA-256 checksum](https://raw.githubusercontent.com/CHASEONX/homebridge-homeon-connect/main/releases/homebridge-homeon-connect-0.2.2.tgz.sha256) to the Homebridge computer. The package includes the plugin and the pairing command. The HomeOn app runs on your phone or tablet.

On a Mac, you can also download and verify both files in Terminal. Run these commands in an empty folder.

```sh
base=https://raw.githubusercontent.com/CHASEONX/homebridge-homeon-connect/main/releases
file=homebridge-homeon-connect-0.2.2.tgz
curl -fLO "$base/$file" &&
  curl -fLO "$base/$file.sha256" &&
  shasum -a 256 -c "$file.sha256"
```

Continue only if verification prints `homebridge-homeon-connect-0.2.2.tgz: OK`. Back up your Homebridge configuration before updating. Keep your existing HomeOn storage folder and certificate.

## Install the local package

This version is pending field testing. From the download folder, use the same Node environment and prefix as your other Homebridge plugins.

```sh
npm install -g ./homebridge-homeon-connect-0.2.2.tgz
```

To build the package from a reviewed source checkout, run `npm pack` in the plugin directory. Configure the plugin in Homebridge UI or add a platform entry like the example below to your existing platforms list. Replace the address with this computer's private address. The optional rooms dictionary maps Homebridge UI service uniqueId values to custom room names.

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

After saving, restart your test bridge. **If your manager is already connected, keep its existing link and skip to [Invite a guest](#invite-a-guest) or [Link a trusted iPhone or iPad](#link-a-trusted-iphone-or-ipad).**

For first-time setup only, run the following in a private terminal as the Homebridge service user, substituting your actual storage directory.

```sh
homeon-pair /path/to/homebridge/storage
```

1. On your own device choose **Set up my residence → Homebridge only** or **Settings → Device Management & Guest Access → Set up HomeOn Connect** in a mixed home. Scan the owner code or paste the entire line beginning with HO1. This code grants management access. Never send it to guests. One device manages a bridge. Claiming a new owner code replaces the manager, disconnects all linked dashboards and clears the shared profile. Use **Duplicate this device** for additional screens. Approved guest grants remain until revoked. New owner pairing cancels pending invitations and approval requests.

## Invite a guest

Use HomeOn Connect 0.2.2 and the updated HomeOn app. The new plugin supplies the guest name during pairing and supports replacing an unclaimed QR. Existing approved guests and the manager keep their credentials when you update in place.

1. In **Settings → Device Management & Guest Access**, select **Invite a guest**. Enter the name, choose the visit period and tap **Choose devices**. Start with one read-only device. Save a preset to reuse the same permissions for another visit.
2. Choose **Generate guest QR code** and show it privately. The QR carries a local bridge address, port, certificate fingerprint and one-use guest ticket. The bridge keeps the permission list. An invitation expires after 15 minutes, at the visit’s end or on bridge restart, whichever comes first. A pending claim must be approved before its deadline. The manager can reopen a pending invitation or replace a lost code before it is claimed. Replacing it immediately invalidates the previous ticket.
3. On the same Wi-Fi, the guest scans using iPhone Camera with HomeOn installed or chooses **Join as a guest → Scan QR code** inside HomeOn. The text code from **Share code privately** also works in the paste field. Tap **Connect** and authenticate. The phone creates its own sign-in. No owner login is needed.
4. Keep the invitation open on the manager. Compare the six digits on both devices before approval. Verify control, pause and revocation. A scheduled guest must wait until the start time. No guest can add another guest.
5. The manager can cancel invitations or requests and remove guests from the list. Before approval, a guest can also tap **Cancel request** on their own phone. Removing a home locally only deletes that phone’s local link. Re-pair if the host address or pinned certificate changes.

## Link a trusted iPhone or iPad

Use the updated HomeOn app and HomeOn Connect 0.2.0 or later. Installing a plugin update preserves the current manager and approved guest grants. Keep the existing storage folder and certificate.

1. On the manager, open **Settings → Device Management & Guest Access → Manage devices → Duplicate this device**. Review the access scope, authenticate and show the code privately. It expires after 15 minutes. The QR code contains a single-use ticket, endpoint, certificate fingerprint and a random key used only for this invitation. The bridge releases the encrypted profile key only to that approved device. Keep it private even after it expires.
2. On the second device, open **Set up my residence → Link to another device**. For a home already in HomeOn without a bridge, use **Manage devices → Link to another device**. Name the device, scan or paste the code and tap **Connect**. Compare six digits before approving on the manager.
3. Review the copy and confirm the same Apple Home if applicable. Apple Home access must already be shared separately. Each approved device has its own credential and full control of supported bridge accessories, including future additions. Only the manager can add, rename or remove devices, manage guests and publish the dashboard.
4. With HomeOn open and unlocked on home Wi-Fi, change a theme on either screen. Check the other screen after a refresh. The last theme received by the bridge wins, including changes queued offline. Choose **Remove device** on the manager to stop future sync and bridge commands. This leaves any downloaded settings and Apple Home permissions intact.

The app encrypts profile snapshots up to 48 MB and theme changes on the device. The bridge stores the encrypted snapshot in `profile.bin`, plus encrypted theme data, device names, types and credential digests in `grants.json`. Last contact times and unused invitations are held in memory. The bridge clears the shared snapshot and theme when it processes removal or expiry of the last linked device or invitation. Removing a linked home on the device also tries to leave the list. If offline, remove it from the manager too. Keep the storage directory and backups private.

## Guest activity

The owner can change **Settings → Connection health → Show in guest mode** in HomeOn. The next owner refresh saves this choice on the bridge. Updated guest apps apply it on their next refresh and build activity from shared devices only. The bridge receives no owner history or known-device list. Use device permissions to change what a guest can read or control.

## Security and operation

The plugin binds to the specified LAN address and uses a self-signed TLS certificate. Pairing transfers its SHA-256 fingerprint out of band. Keep the homeon directory in the Homebridge storage folder private. It contains the TLS key, endpoint, setup ticket digest, guest names, permissions, dates and digests of device credentials. Protect backups too. Phones store their own credential in Keychain. Never post setup output, credentials, certificates or real device inventories in issues. Disable the plugin before replacing a key or retiring a bridge. Generate new owner credentials and review guest grants after recovery.

Control requests are checked on the bridge. Revocation stops future requests. It cannot recall operations already sent. The plugin does not override vendor access or Apple Home permissions. If HomeOn shows no devices, confirm the bridge is awake, the phone has Local Network permission, the UI can already control those devices and the service environment is configured. A guest Wi-Fi network with client isolation may block connections.

Run `node --test test.js` with Node 22.12+ and OpenSSL. Tests use temporary files, private fixture credentials, and loopback only. A passing suite does not certify physical accessory compatibility. See [HomeOn support](https://chase-on.com/pages/homeon-support) and the [privacy notice](https://chase-on.com/pages/homeon-privacy-policy).
