// porter port <game>: one command from a Spawn game folder to a project that ships on the web,
// Steam (Electron), Android and iOS (Capacitor). It analyzes the game, downloads its store files,
// builds the web version and writes the app shells around it.
import { MARK } from './github.js'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { analyzeGame, printReport } from './analyze.js'
import { fetchAssets } from './assets.js'

const PORTER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export async function port(gameDir, opts = {}) {
  const game = path.resolve(gameDir)
  const cfg = fs.existsSync(path.join(game, 'world.config.yaml')) ? fs.readFileSync(path.join(game, 'world.config.yaml'), 'utf8') : ''
  const name = opts.name || cfg.match(/^name:\s*(.+)$/m)?.[1]?.trim() || path.basename(game)
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'game'
  const id = opts.id || `com.porter.${slug.replace(/-/g, '')}`
  const out = path.resolve(opts.out || path.join(PORTER, 'ports', slug))
  const log = opts.log || console.log
  fs.mkdirSync(out, { recursive: true })

  log(`1/4 reading ${name}`)
  const report = analyzeGame(game)
  fs.writeFileSync(path.join(out, 'PORT-REPORT.md'), '# What the porter found\n\n```\n' + printReport(report) + '\n```\n')

  log('2/4 store files')
  const a = await fetchAssets(game, { log: () => {} })
  log(`    ${a.names} files, ${a.failed.length} missing`)

  log('3/4 building the web version')
  execFileSync(process.execPath, [path.join(PORTER, 'node_modules/vite/bin/vite.js'), 'build', '--config', path.join(PORTER, 'web/vite.config.js'), '--logLevel', 'warn'], {
    cwd: PORTER, stdio: 'inherit', env: { ...process.env, GAME: game, OUT: path.join(out, 'web'), PORTER_ROOMS: opts.rooms || '' },
  })

  // the page's title is the game's
  const page = path.join(out, 'web/index.html')
  if (fs.existsSync(page)) fs.writeFileSync(page, fs.readFileSync(page, 'utf8').replace(/<title>[^<]*<\/title>/, `<title>${name.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)}</title>`))

  log('4/4 app shells: Steam (Electron), Android and iOS (Capacitor), the room server, GitHub builds')
  writeShells(out, { name, slug, id, rooms: opts.rooms })
  // the game's own code, as made on Spawn, kept beside its port
  fs.rmSync(path.join(out, 'game'), { recursive: true, force: true })
  fs.cpSync(game, path.join(out, 'game'), { recursive: true, filter: (f) => !/[\\/](\.git|node_modules|standalone)([\\/]|$)/.test(path.relative(game, f) ? '/' + path.relative(game, f) : '') })
  log(`\nDone: ${out}\n  web/            upload anywhere (itch.io, your site)\n  npm install, then: npm run desktop | pack:win | pack:linux | pack:mac | android | ios\n  README.md       the steps for each store`)
  return { out, name, id, report, assets: a }
}

function write(f, text) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text) }

export function writeShells(out, { name, slug, id, rooms }) {
  // multiplayer: the room server, to run anywhere node runs
  write(path.join(out, 'server/room.js'), fs.readFileSync(path.join(PORTER, 'server/room.js'), 'utf8'))
  write(path.join(out, 'server/package.json'), JSON.stringify({ name: slug + '-rooms', private: true, type: 'module', scripts: { start: 'node room.js' }, dependencies: { ws: '^8.18.0' } }, null, 2) + '\n')
  write(path.join(out, 'server/Dockerfile'), 'FROM node:22-alpine\nWORKDIR /app\nCOPY package.json room.js ./\nRUN npm install --omit=dev\nENV PORT=8790\nEXPOSE 8790\nCMD ["node", "room.js"]\n')
  const pkgFile = path.join(out, 'package.json')
  const old = fs.existsSync(pkgFile) ? JSON.parse(fs.readFileSync(pkgFile, 'utf8')) : {}
  write(pkgFile, JSON.stringify({
    name: slug, productName: name, version: old.version || '1.0.0', private: true,
    main: 'electron/main.cjs',
    scripts: {
      desktop: 'electron . --windowed',
      'pack:win': 'electron-builder --win dir',
      'pack:linux': 'electron-builder --linux dir',
      'pack:mac': 'electron-builder --mac dir',
      android: 'npx cap add android 2>/dev/null; npx cap sync android && cd android && ./gradlew assembleDebug',
      'android:release': 'npx cap sync android && cd android && ./gradlew bundleRelease',
      ios: 'npx cap add ios 2>/dev/null; npx cap sync ios && npx cap open ios',
      serve: 'npx --yes serve web',
      rooms: 'cd server && npm install && npm start',
    },
    dependencies: { '@capacitor/android': '^9.2.0', '@capacitor/core': '^9.2.0', '@capacitor/ios': '^9.2.0', '@capacitor/status-bar': '^9.0.2' },
    devDependencies: { '@capacitor/cli': '^9.2.0', electron: '^39.0.0', 'electron-builder': '^26.0.0' },
    build: {
      appId: id, productName: name, directories: { output: 'release' },
      files: ['electron/**', 'web/**'],
      win: { target: 'dir' }, linux: { target: 'dir' }, mac: { target: 'dir' },
    },
  }, null, 2) + '\n')
  // iOS: the game owns the glass. Capacitor's web view sits in a scroll view that holds each touch
  // back to see if it scrolls and can cancel a drag; iOS holds back touches by the edges for its own
  // swipes. Both make thumbs miss: this view turns them off, and the iOS workflow puts it in place.
  write(path.join(out, 'native/CapacitorView.swift'), `import SwiftUI
import WebKit
import Capacitor

// Written by Porter (the iOS workflow copies it over Capacitor's own).
class GameViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        guard let web = webView else { return }
        web.isMultipleTouchEnabled = true
        let scroll = web.scrollView
        scroll.isScrollEnabled = false
        scroll.bounces = false
        scroll.delaysContentTouches = false
        scroll.canCancelContentTouches = false
        scroll.pinchGestureRecognizer?.isEnabled = false
        scroll.panGestureRecognizer.isEnabled = false
        scroll.minimumZoomScale = 1
        scroll.maximumZoomScale = 1
        scroll.contentInsetAdjustmentBehavior = .never
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        GameViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

// SwiftUI asks its own view, not the one inside, whether the edges are the game's.
struct GameGlass: ViewModifier {
    func body(content: Content) -> some View {
        content.defersSystemGestures(on: .all).persistentSystemOverlays(.hidden)
    }
}
`)
  write(path.join(out, 'capacitor.config.json'), JSON.stringify({
    appId: id, appName: name, webDir: 'web', backgroundColor: '#000000',
    ios: { contentInset: 'never', scrollEnabled: false, allowsLinkPreview: false }, plugins: { StatusBar: { overlaysWebView: true, style: 'DARK' } },
  }, null, 2) + '\n')
  write(path.join(out, 'electron/main.cjs'), `// ${name} on the desktop (Steam): the web version full screen in its own window. F11 toggles.
const { app, BrowserWindow, Menu } = require('electron')
const path = require('node:path')
app.commandLine.appendSwitch('enable-unsafe-webgpu')
app.commandLine.appendSwitch('ignore-gpu-blocklist')
app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 1600, height: 900, fullscreen: !process.argv.includes('--windowed'), backgroundColor: '#000000', title: ${JSON.stringify(name)},
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
  })
  Menu.setApplicationMenu(null)
  win.loadFile(path.join(__dirname, '..', 'web', 'index.html'))
  win.webContents.on('before-input-event', (e, i) => { if (i.type === 'keyDown' && i.key === 'F11') { win.setFullScreen(!win.isFullScreen()); e.preventDefault() } })
})
app.on('window-all-closed', () => app.quit())
`)
  write(path.join(out, 'steam/app_build.vdf'), `"AppBuild"\n{\n\t"AppID" "YOUR_APP_ID"\n\t"Desc" "${name} build"\n\t"ContentRoot" "../release/"\n\t"BuildOutput" "./output/"\n\t"Depots"\n\t{\n\t\t"YOUR_WINDOWS_DEPOT_ID" "depot_windows.vdf"\n\t}\n}\n`)
  write(path.join(out, 'steam/depot_windows.vdf'), `"DepotBuild"\n{\n\t"DepotID" "YOUR_WINDOWS_DEPOT_ID"\n\t"FileMapping"\n\t{\n\t\t"LocalPath" "win-unpacked/*"\n\t\t"DepotPath" "."\n\t\t"Recursive" "1"\n\t}\n}\n`)
  writeWorkflows(out, { name, slug })
  write(path.join(out, '.gitignore'), 'node_modules\nrelease\nandroid/app/build\n*.keystore\nkeystore.properties\n')
  write(path.join(out, 'README.md'), `# ${name}, ported

Made by Porter from the game on Spawn. \`web/\` is the whole game, ready to run; everything else
wraps it for a store. \`game/\` is the game's own code as it is on Spawn. PORT-REPORT.md says what
Porter found in it.

## Builds on GitHub

Every push to main builds the game in this repository's **Actions** tab:

- **Android**: a debug APK to install on a phone (the run's Artifacts).
- **Desktop**: Windows, macOS and Linux builds; the Windows one is what goes to Steam.
- **iOS**: with an App Store Connect key in the repository's secrets, a signed build sent to TestFlight; without one, an unsigned .ipa.
- **Web** (run by hand): publishes \`web/\` on GitHub Pages.

## On your own computer

    npm install

| Where | How |
| --- | --- |
| Web (itch.io, your site) | upload \`web/\` as it is, or \`npm run serve\` to try it |
| Steam (Windows/Linux/macOS) | \`npm run pack:win\` (or pack:linux, pack:mac), then upload \`release/\` with steamcmd and \`steam/app_build.vdf\` after filling in your app and depot ids |
| Android (Google Play) | \`npm run android\` for a test APK; \`npm run android:release\` for the bundle (sign it with your own keystore, kept out of git) |
| iOS (App Store) | on a Mac with Xcode: \`npm run ios\`, then sign and archive in Xcode |

The game draws with WebGPU. Desktop Chrome, Edge and the Electron build have it; Android needs a recent
Chrome WebView (Android 12+); iOS needs iOS 26 or later.

## Multiplayer

Every device runs the game; a small room server passes each device's things to the others. The
room's first device (the host) runs the world's rules: rounds, waves, pickups. If it leaves, the next
one takes over.

- Run the server: \`npm run rooms\` (port 8790; PORT to change it), or deploy \`server/\` anywhere
  that runs node or Docker (Fly.io, Render, a VPS). Put it behind https so it is \`wss://\`.
- ${rooms ? `This build joins \`${rooms}\` (room "public") by itself; \`?solo\` plays alone.` : 'This build plays alone unless the page has \`?room=<name>&server=wss://your.server/\`. Port again with \`--rooms wss://your.server/\` to join it by default.'}
- \`?room=<name>\` picks a room; \`?name=<name>\` the player's name. Health check: \`/health\`. App id: \`${id}\`; change it in package.json
and capacitor.config.json before the first store upload, since stores fix it forever.
`)
}

// GitHub Actions in the game's repository: an Android APK and desktop builds on every push, the
// web version on GitHub Pages when asked. Their results are under the repository's Actions tab.
export function writeWorkflows(out, { name, slug }) {
  const wf = (f, text) => write(path.join(out, '.github/workflows', f), MARK + '\n' + text)
  wf('android.yml', `# ${name} for Android: a debug APK on every push (Actions > Android > the run > Artifacts).
name: Android
on:
  push: { branches: [main] }
  workflow_dispatch:
jobs:
  apk:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24 }
      - uses: actions/setup-java@v4
        with: { distribution: temurin, java-version: 21 }
      - run: npm install --no-audit --no-fund
        env: { ELECTRON_SKIP_BINARY_DOWNLOAD: 1 }
      - run: "[ -d android ] || npx cap add android"
      - run: npx cap sync android
      - run: cd android && ./gradlew assembleDebug --no-daemon
      - uses: actions/upload-artifact@v4
        with:
          name: ${slug}-android
          path: android/app/build/outputs/apk/debug/*.apk
          retention-days: 3
`)
  wf('desktop.yml', `# ${name} on the desktop (for Steam): Windows, macOS and Linux builds on every push
# (Actions > Desktop > the run > Artifacts). Upload the Windows one to Steam with steam/app_build.vdf.
name: Desktop
on:
  push: { branches: [main] }
  workflow_dispatch:
jobs:
  build:
    strategy:
      matrix:
        include:
          - { os: windows-latest, target: --win }
          - { os: macos-latest, target: --mac }
          - { os: ubuntu-latest, target: --linux }
    runs-on: \${{ matrix.os }}
    steps:
      # a game's long file names (its models are named by their description) pass Windows' old 260-letter limit
      - if: runner.os == 'Windows'
        run: git config --system core.longpaths true
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24 }
      - run: npm install --no-audit --no-fund
      - run: npx electron-builder \${{ matrix.target }} dir --publish never
      - uses: actions/upload-artifact@v4
        with:
          name: ${slug}-\${{ matrix.os }}
          path: release/*/
          retention-days: 3
`)
  wf('ios.yml', `# ${name} for iOS on every push (Actions > iOS). With the App Store Connect key in this
# repository's secrets (ASC_API_KEY_P8: the whole .p8 file, ASC_KEY_ID, ASC_ISSUER_ID, APPLE_TEAM_ID;
# Porter copies them here when its own repository has them), it signs the app and sends it to
# TestFlight. The app must exist once in App Store Connect (Apps > + > New App) with the bundle ID
# in capacitor.config.json. Without the key it builds an unsigned .ipa (the run's Artifacts).
# Mac machines count 10x against GitHub's free minutes for private repositories.
name: iOS
on:
  push: { branches: [main] }
  workflow_dispatch:
    inputs:
      mac:
        description: "Which Mac: macos-15-intel (usually free at once) or macos-latest (newer, sometimes a long wait)"
        type: choice
        options: [macos-15-intel, macos-latest]
        default: macos-15-intel
concurrency: { group: ios }
jobs:
  ios:
    runs-on: \${{ inputs.mac || 'macos-15-intel' }}
    timeout-minutes: 60
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24 }
      - uses: maxim-lobanov/setup-xcode@v1
        with: { xcode-version: latest-stable }
      - run: npm install --no-audit --no-fund
        env: { ELECTRON_SKIP_BINARY_DOWNLOAD: 1 }
      - run: "[ -d ios ] || npx cap add ios"
      - run: npx cap sync ios
      - name: Touch belongs to the game
        run: |
          [ -f native/CapacitorView.swift ] && cp native/CapacitorView.swift ios/App/App/CapacitorView.swift
          grep -q GameGlass ios/App/App/App.swift || sed -i '' 's/\\.ignoresSafeArea()$/.ignoresSafeArea().modifier(GameGlass())/' ios/App/App/App.swift
          grep -n GameGlass ios/App/App/App.swift
      - name: App Store Connect key
        env:
          P8: \${{ secrets.ASC_API_KEY_P8 }}
          KEY_ID: \${{ secrets.ASC_KEY_ID }}
          ISSUER: \${{ secrets.ASC_ISSUER_ID }}
          TEAM: \${{ secrets.APPLE_TEAM_ID }}
        run: |
          if [ -n "$P8" ] && [ -n "$KEY_ID" ] && [ -n "$ISSUER" ] && [ -n "$TEAM" ]; then
            printf '%s\\n' "$P8" > "$RUNNER_TEMP/AuthKey.p8"
            { echo "SIGN=1"; echo "KEY_ID=$KEY_ID"; echo "ISSUER=$ISSUER"; echo "TEAM=$TEAM"; } >> "$GITHUB_ENV"
          else
            echo "No App Store Connect key here: building an unsigned app." >> "$GITHUB_STEP_SUMMARY"
          fi
      - name: Version, build number and export compliance
        run: |
          plist=ios/App/App/Info.plist
          /usr/libexec/PlistBuddy -c "Add :ITSAppUsesNonExemptEncryption bool false" $plist 2>/dev/null || /usr/libexec/PlistBuddy -c "Set :ITSAppUsesNonExemptEncryption false" $plist
          echo "VERSION=$(node -p "require('./package.json').version || '1.0.0'")" >> "$GITHUB_ENV"
          # the build number: the date and time (yyddd hhmm), so it only grows, whichever repository builds it
          echo "BUILD=$(date -u +%y%j%H%M)" >> "$GITHUB_ENV"
      - name: Build (unsigned)
        if: env.SIGN != '1'
        run: |
          xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release \\
            -sdk iphoneos -destination 'generic/platform=iOS' -derivedDataPath build \\
            MARKETING_VERSION=$VERSION CURRENT_PROJECT_VERSION=$BUILD \\
            CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY= build
          mkdir -p Payload && cp -R build/Build/Products/Release-iphoneos/App.app Payload/
          zip -qry ${slug}-unsigned.ipa Payload
      - uses: actions/upload-artifact@v4
        if: env.SIGN != '1'
        with: { name: ${slug}-ios, path: ${slug}-unsigned.ipa, retention-days: 3 }
      - name: Sign and send to TestFlight
        if: env.SIGN == '1'
        run: |
          auth="-allowProvisioningUpdates -authenticationKeyPath $RUNNER_TEMP/AuthKey.p8 -authenticationKeyID $KEY_ID -authenticationKeyIssuerID $ISSUER"
          xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release \\
            -destination 'generic/platform=iOS' -archivePath "$RUNNER_TEMP/App.xcarchive" \\
            DEVELOPMENT_TEAM=$TEAM MARKETING_VERSION=$VERSION CURRENT_PROJECT_VERSION=$BUILD \\
            CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY= archive
          # signed only here, with the distribution certificate Apple keeps for the team (cloud signing),
          # since each build machine is new and keeps no keys
          cat > "$RUNNER_TEMP/export.plist" <<PLIST
          <?xml version="1.0" encoding="UTF-8"?>
          <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
          <plist version="1.0"><dict>
            <key>method</key><string>app-store-connect</string>
            <key>destination</key><string>upload</string>
            <key>teamID</key><string>$TEAM</string>
            <key>signingStyle</key><string>automatic</string>
            <key>manageAppVersionAndBuildNumber</key><false/>
          </dict></plist>
          PLIST
          if ! xcodebuild -exportArchive -archivePath "$RUNNER_TEMP/App.xcarchive" \\
            -exportOptionsPlist "$RUNNER_TEMP/export.plist" -exportPath "$RUNNER_TEMP/export" $auth; then
            id=$(node -p "require('./capacitor.config.json').appId")
            echo "::error::Apple did not take the upload. "Error Downloading App Information" means App Store Connect has no app with this bundle ID yet: make it once in App Store Connect (Apps > + > New App) with bundle ID $id, then run this again."
            exit 1
          fi
          echo "Sent build $VERSION ($BUILD) to App Store Connect. It shows in TestFlight once Apple has processed it (usually 5-30 minutes)." >> "$GITHUB_STEP_SUMMARY"
`)
  wf('web.yml', `# ${name} on the web: publishes web/ to GitHub Pages. Run it by hand (Actions > Web > Run
# workflow) after turning on Pages (Settings > Pages > Source: GitHub Actions). Free for public
# repositories; a private one needs a paid GitHub plan for Pages.
name: Web
on: workflow_dispatch
permissions: { contents: read, pages: write, id-token: write }
jobs:
  pages:
    runs-on: ubuntu-latest
    environment: { name: github-pages }
    steps:
      - uses: actions/checkout@v4
      - uses: actions/upload-pages-artifact@v3
        with: { path: web }
      - uses: actions/deploy-pages@v4
`)
}
