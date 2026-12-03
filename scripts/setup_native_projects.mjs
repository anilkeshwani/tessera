// Creates the Capacitor ios/ and android/ projects when missing and applies Tessera's customizations.
// Idempotent: running it again changes nothing. CI calls it before every native build.
// Usage: node scripts/setup_native_projects.mjs [ios] [android]   (default: both)
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const at = (...p) => join(root, ...p);
const targets = process.argv.slice(2).filter((a) => a === 'ios' || a === 'android');
const wanted = targets.length ? targets : ['ios', 'android'];

const read = (p) => readFileSync(p, 'utf8');
function edit(file, fn) {
  const before = read(file);
  const after = fn(before);
  if (after !== before) {
    writeFileSync(file, after);
    console.log(`updated ${file.replace(root, '')}`);
  }
}

function capAdd(platform) {
  if (existsSync(at(platform))) return;
  if (!existsSync(at('dist'))) throw new Error('dist/ is missing: run the web build in capacitor mode first');
  execFileSync('npx', ['cap', 'add', platform], { cwd: root, stdio: 'inherit' });
}

// ---------- iOS ----------
function setupIos() {
  capAdd('ios');
  const plist = at('ios/App/App/Info.plist');
  edit(plist, (s) => {
    const add = (key, xml) => (s.includes(`<key>${key}</key>`) ? s : s.replace(/<\/dict>\s*<\/plist>\s*$/, `\t<key>${key}</key>\n${xml}\n</dict>\n</plist>\n`));
    s = add('UIFileSharingEnabled', '\t<true/>');
    s = add('LSSupportsOpeningDocumentsInPlace', '\t<true/>');
    s = add(
      'CFBundleURLTypes',
      '\t<array>\n\t\t<dict>\n\t\t\t<key>CFBundleURLName</key>\n\t\t\t<string>io.keshwani.tessera</string>\n\t\t\t<key>CFBundleURLSchemes</key>\n\t\t\t<array>\n\t\t\t\t<string>tessera</string>\n\t\t\t</array>\n\t\t</dict>\n\t</array>',
    );
    return s.replace(/<key>CFBundleDisplayName<\/key>\s*<string>[^<]*<\/string>/, '<key>CFBundleDisplayName</key>\n\t<string>Tessera</string>');
  });

  // Required-reason API declaration: Filesystem reads file timestamps (reason C617.1).
  const privacy = at('ios/App/App/PrivacyInfo.xcprivacy');
  if (!existsSync(privacy)) {
    writeFileSync(
      privacy,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>NSPrivacyTracking</key>
	<false/>
	<key>NSPrivacyTrackingDomains</key>
	<array/>
	<key>NSPrivacyCollectedDataTypes</key>
	<array/>
	<key>NSPrivacyAccessedAPITypes</key>
	<array>
		<dict>
			<key>NSPrivacyAccessedAPIType</key>
			<string>NSPrivacyAccessedAPICategoryFileTimestamp</string>
			<key>NSPrivacyAccessedAPITypeReasons</key>
			<array>
				<string>C617.1</string>
			</array>
		</dict>
		<dict>
			<key>NSPrivacyAccessedAPIType</key>
			<string>NSPrivacyAccessedAPICategoryUserDefaults</string>
			<key>NSPrivacyAccessedAPITypeReasons</key>
			<array>
				<string>CA92.1</string>
			</array>
		</dict>
	</array>
</dict>
</plist>
`,
    );
    console.log('wrote ios/App/App/PrivacyInfo.xcprivacy');
  }
  // Xcode 16+ projects pick the file up on their own; objectVersion 60 projects need explicit references.
  const pbx = at('ios/App/App.xcodeproj/project.pbxproj');
  edit(pbx, (s) => {
    if (s.includes('PrivacyInfo.xcprivacy') || s.includes('PBXFileSystemSynchronizedRootGroup')) return s;
    const ref = '7A1B2C3D4E5F60718293A4B1';
    const build = '7A1B2C3D4E5F60718293A4B2';
    s = s.replace(/(\t\t504EC30F1FED79650016851F \/\* Assets.xcassets in Resources \*\/[^\n]*\n)/, `$1\t\t${build} /* PrivacyInfo.xcprivacy in Resources */ = {isa = PBXBuildFile; fileRef = ${ref} /* PrivacyInfo.xcprivacy */; };\n`);
    s = s.replace(/(\t\t504EC30E1FED79650016851F \/\* Assets.xcassets \*\/ = [^\n]*\n)/, `$1\t\t${ref} /* PrivacyInfo.xcprivacy */ = {isa = PBXFileReference; lastKnownFileType = text.xml; path = PrivacyInfo.xcprivacy; sourceTree = "<group>"; };\n`);
    s = s.replace(/(\t\t\t\t504EC3131FED79650016851F \/\* Info.plist \*\/,\n)/, `$1\t\t\t\t${ref} /* PrivacyInfo.xcprivacy */,\n`);
    s = s.replace(/(\t\t\t\t504EC30F1FED79650016851F \/\* Assets.xcassets in Resources \*\/,\n)/, `$1\t\t\t\t${build} /* PrivacyInfo.xcprivacy in Resources */,\n`);
    return s;
  });

  const icon = at('build/ios-appicon-1024.png');
  const dest = at('ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png');
  if (existsSync(icon) && existsSync(dest)) copyFileSync(icon, dest);
}

// ---------- Android ----------
const PLUGIN_JAVA = `package io.keshwani.tessera;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Reports and requests the "all files access" grant (MANAGE_EXTERNAL_STORAGE) used by Tessera's shared-folder vaults. */
@CapacitorPlugin(name = "AllFilesAccess")
public class AllFilesAccessPlugin extends Plugin {

    @PluginMethod
    public void isGranted(PluginCall call) {
        JSObject res = new JSObject();
        res.put("granted", Build.VERSION.SDK_INT < Build.VERSION_CODES.R || Environment.isExternalStorageManager());
        call.resolve(res);
    }

    /** Opens the per-app "All files access" settings page; the user flips the switch and returns to the app. */
    @PluginMethod
    public void openSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            call.resolve();
            return;
        }
        Intent intent = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:" + getContext().getPackageName()));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(intent);
        } catch (ActivityNotFoundException e) {
            Intent fallback = new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION);
            fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(fallback);
        }
        call.resolve();
    }
}
`;

const MAIN_ACTIVITY = `package io.keshwani.tessera;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(AllFilesAccessPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
`;

function setupAndroid() {
  capAdd('android');
  const javaDir = at('android/app/src/main/java/io/keshwani/tessera');
  mkdirSync(javaDir, { recursive: true });
  if (!existsSync(join(javaDir, 'AllFilesAccessPlugin.java')) || read(join(javaDir, 'AllFilesAccessPlugin.java')) !== PLUGIN_JAVA) writeFileSync(join(javaDir, 'AllFilesAccessPlugin.java'), PLUGIN_JAVA);
  edit(join(javaDir, 'MainActivity.java'), () => MAIN_ACTIVITY);

  edit(at('android/app/src/main/AndroidManifest.xml'), (s) => {
    if (!s.includes('android:windowSoftInputMode')) s = s.replace('android:launchMode="singleTask"', 'android:launchMode="singleTask"\n            android:windowSoftInputMode="adjustResize"');
    if (!s.includes('android:largeHeap')) s = s.replace('android:allowBackup="true"', 'android:allowBackup="true"\n        android:largeHeap="true"\n        android:requestLegacyExternalStorage="true"');
    if (!s.includes('android:scheme="tessera"')) {
      s = s.replace(
        /(\s*<\/activity>)/,
        `
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="tessera" />
            </intent-filter>
$1`,
      );
    }
    if (!s.includes('MANAGE_EXTERNAL_STORAGE')) {
      s = s.replace(
        '<uses-permission android:name="android.permission.INTERNET" />',
        `<uses-permission android:name="android.permission.INTERNET" />
    <!-- Storage before Android 11 -->
    <uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />
    <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="29" />
    <!-- "All files access": lets a vault live in a user-chosen shared folder. Sideloaded builds only; Google Play restricts it. -->
    <uses-permission android:name="android.permission.MANAGE_EXTERNAL_STORAGE" />`,
      );
    }
    return s;
  });

  edit(at('android/app/src/main/res/values/ic_launcher_background.xml'), (s) => s.replace('#FFFFFF', '#171C33'));
  for (const d of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
    const src = at('build/android', `mipmap-${d}`);
    if (!existsSync(src)) continue;
    for (const f of readdirSync(src)) copyFileSync(join(src, f), at('android/app/src/main/res', `mipmap-${d}`, f));
  }
}

if (wanted.includes('ios')) setupIos();
if (wanted.includes('android')) setupAndroid();
