# Mac iOS Build Server

Local Mac build server for compiling iOS apps without EAS (Expo Application Services).

## Overview

This server runs on a Mac and provides an HTTP API for:
- Syncing projects from GitHub or zip files
- Running `expo prebuild` to generate native iOS projects
- Building and signing IPA files using `xcodebuild`
- Uploading builds to App Store Connect via Fastlane

## Architecture

```
┌─────────────────────────────────────────────────────────────────────────┐
│                          Windows/Any Machine                             │
│                                                                          │
│  AppForge Pipeline → GitHub Push → iOSBuildClient.ts (HTTP Request)     │
└────────────────────────────────────┬────────────────────────────────────┘
                                     │
                                     ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                              Mac Build Server                            │
│                                                                          │
│  ┌──────────────┐    ┌──────────────┐    ┌──────────────┐              │
│  │ Express API  │ →  │ Build Worker │ →  │  Xcode CLI   │              │
│  │  (HTTP)      │    │  (Queue)     │    │  (xcodebuild)│              │
│  └──────────────┘    └──────────────┘    └──────────────┘              │
│         │                   │                   │                        │
│         ▼                   ▼                   ▼                        │
│  POST /sync          git clone/pull      npx expo prebuild              │
│  POST /build         npm install         xcodebuild archive             │
│  GET /status         pod install         xcodebuild exportArchive       │
│                                                                          │
│  Output: .ipa file → Fastlane deliver → App Store Connect               │
└─────────────────────────────────────────────────────────────────────────┘
```

## Quick Start

### 1. Install Dependencies

```bash
# Clone the repo (if you haven't)
git clone https://github.com/your-org/appforge-ai.git
cd appforge-ai/mac-build-server

# Install system dependencies
chmod +x scripts/*.sh signing/*.sh
./scripts/install-dependencies.sh
```

### 2. Configure Code Signing

```bash
# Place your .p12 certificate and .mobileprovision in the signing directory
cd signing
./setup-signing.sh
```

### 3. Configure Environment

```bash
cp .env.example .env
# Edit .env with your credentials
```

Required environment variables:
- `APPLE_TEAM_ID` - Your Apple Developer Team ID
- `PROVISIONING_PROFILE_NAME` - Name of your App Store distribution profile
- `GITHUB_TOKEN` - (optional) For cloning private repositories

### 4. Start the Server

```bash
npm start
# or
./scripts/start-server.sh
```

The server will start on `http://0.0.0.0:3001` by default.

## API Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/health` | GET/POST | Server health check |
| `/sync` | POST | Sync project from zip or GitHub |
| `/sync/file` | POST | Sync single file (incremental) |
| `/build` | POST | Start build for synced project |
| `/build/quick` | POST | Sync + build in one request |
| `/status/:jobId` | GET | Get build status |
| `/status/:jobId/logs` | GET | Get build logs |
| `/build/:jobId/cancel` | POST | Cancel a build |
| `/artifacts/:jobId` | GET | Download IPA file |
| `/jobs` | GET | List all jobs |

## Usage Examples

### Health Check

```bash
curl http://mac-mini:3001/health
```

### Sync from GitHub and Build

```bash
curl -X POST http://mac-mini:3001/build/quick \
  -H "Content-Type: application/json" \
  -H "x-api-token: your-token" \
  -d '{
    "projectName": "my-app",
    "repoUrl": "https://github.com/user/my-app",
    "branch": "main",
    "buildType": "release",
    "uploadToAppStore": true
  }'
```

### Check Build Status

```bash
curl http://mac-mini:3001/status/job-uuid-here \
  -H "x-api-token: your-token"
```

### Download IPA

```bash
curl -O http://mac-mini:3001/artifacts/job-uuid-here \
  -H "x-api-token: your-token"
```

## Build Process

The build worker executes these steps:

1. **Sync** - Clone/pull from GitHub or extract zip
2. **npm install** - Install JavaScript dependencies
3. **expo prebuild** - Generate native iOS project
4. **pod install** - Install CocoaPods dependencies
5. **xcodebuild archive** - Create signed archive
6. **xcodebuild export** - Export IPA file
7. **fastlane upload** (optional) - Upload to App Store Connect

## Code Signing Setup

### Export Certificate

1. Open Keychain Access on your development Mac
2. Find your "Apple Distribution" certificate
3. Right-click → Export → Save as .p12

### Download Provisioning Profile

1. Go to [Apple Developer Portal](https://developer.apple.com/account/resources/profiles/list)
2. Download your App Store Distribution profile
3. Copy to `signing/` directory

### Run Setup Script

```bash
cd signing
./setup-signing.sh
```

## Configuration

### Environment Variables

| Variable | Description |
|----------|-------------|
| `IOS_BUILD_SERVER_PORT` | Server port (default: 3001) |
| `IOS_BUILD_SERVER_TOKEN` | API authentication token |
| `BUILD_WORK_DIR` | Build working directory |
| `APPLE_TEAM_ID` | Apple Developer Team ID |
| `SIGNING_IDENTITY` | Code signing identity |
| `PROVISIONING_PROFILE_NAME` | Provisioning profile name |
| `GITHUB_TOKEN` | GitHub token for private repos |
| `APP_STORE_CONNECT_*` | Fastlane upload credentials |

### config/default.json

```json
{
  "server": {
    "port": 3001,
    "host": "0.0.0.0"
  },
  "builds": {
    "workDir": "/tmp/ios-builds",
    "maxConcurrent": 1,
    "timeout": 1800000
  }
}
```

## Client Integration

From AppForge on Windows (or any machine):

```typescript
import { iOSBuildClient } from '../src/services/iOSBuildClient';

const client = new iOSBuildClient({
  host: 'mac-mini.local',
  port: 3001,
  apiToken: 'your-token'
});

// Check server health
const healthy = await client.checkHealth();

// Quick build
const { jobId } = await client.quickBuild(
  './output/my-app',
  'my-app',
  { buildType: 'release' }
);

// Wait for completion
const result = await client.waitForBuild(jobId);
console.log(result.status); // 'success' or 'failed'
```

## Troubleshooting

### Common Issues

| Issue | Cause | Solution |
|-------|-------|----------|
| "No signing certificate" | Certificate not in keychain | Run setup-signing.sh |
| "Provisioning profile not found" | Profile not installed | Copy to ~/Library/MobileDevice/Provisioning Profiles/ |
| "Code signing blocked" | Keychain locked | Set KEYCHAIN_PASSWORD in .env |
| "Pod install failed" | CocoaPods issue | Run `pod repo update` |
| "Module not found" | Missing native module | Delete ios/ and re-run prebuild |

### Logs

Build logs are stored in `logs/` directory:
- `logs/{jobId}.json` - Full build log with timestamps

### Debug Mode

For verbose output:

```bash
DEBUG=* npm start
```

## Security Notes

- The API token (`IOS_BUILD_SERVER_TOKEN`) should be kept secret
- Signing certificates contain sensitive key material
- Consider running on a private network or behind a VPN
- Never expose the server directly to the internet

## Requirements

- macOS 12+ (Monterey or later)
- Xcode 14+ (with command line tools)
- Node.js 18+
- CocoaPods
- Fastlane
- Apple Developer Program membership

## License

MIT
