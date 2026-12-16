# PasteHere for Android

This optional receiver adds PasteHere to the Android share sheet. It requires
Android 8 or later, a current Android System WebView and an internet connection.
Installing the web app alone does not register a receiving target.

## Build and install

Use JDK 17, Gradle 8.11.1, Android SDK Platform 35 and Build Tools 35.0.0.
Set ANDROID_HOME to the SDK directory. From this directory run

```sh
gradle assembleDebug
adb install -r build/outputs/apk/debug/PasteHere-debug.apk
```

The default build opens https://pastehere.app. The chosen site must be running
the web code in this change. For a self-hosted instance, build with
`gradle assembleDebug -PpastehereOrigin=https://clip.example.org`.
Use a trusted HTTPS origin without a path or trailing slash.

## Pair and share

1. Open PasteHere on Android. Use **Join room** and enter the pairing code
   from another device. The companion has its own WebView storage, so this
   step is needed even if Chrome already has access to the room.
2. Share a link from a browser or select several photos in a gallery and
   choose **PasteHere**. Check the preview and tap **Send** or **Cancel**.
3. Verify that sent items arrive on your paired device and cancelled ones
   do not. Text and each attachment are sent separately. If a later upload
   fails, earlier items remain in the room.

Use your regular browser for outgoing sharing. The companion is a receiver
and does not implement browser features such as camera scanning or downloads.
Unpair it from the room before uninstalling to remove its device entry.
