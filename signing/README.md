# iOS Code Signing Setup

This guide explains how to set up code signing for automated iOS builds.

## Prerequisites

1. Apple Developer Program membership ($99/year)
2. A Mac with Keychain Access
3. Your app registered in the Apple Developer Portal

## Step 1: Create Distribution Certificate

If you don't have a distribution certificate:

1. Open Keychain Access on your Mac
2. Go to **Keychain Access → Certificate Assistant → Request a Certificate From a Certificate Authority**
3. Enter your email and select "Saved to disk"
4. Go to [Apple Developer Portal → Certificates](https://developer.apple.com/account/resources/certificates/list)
5. Click **+** → Select **Apple Distribution** → Upload your CSR
6. Download and double-click to install

## Step 2: Export Certificate as .p12

1. Open Keychain Access
2. Select **login** keychain in the sidebar
3. Click **My Certificates** category
4. Find your **Apple Distribution** certificate
5. Right-click → **Export...**
6. Save as `.p12` format
7. Set a password (you'll need this later)
8. Copy the `.p12` file to this directory

## Step 3: Create Provisioning Profile

1. Go to [Apple Developer Portal → Profiles](https://developer.apple.com/account/resources/profiles/list)
2. Click **+** → Select **App Store Connect**
3. Select your app ID
4. Select your distribution certificate
5. Name it (e.g., "MyApp App Store Distribution")
6. Download the `.mobileprovision` file
7. Copy it to this directory

## Step 4: Run Setup Script

```bash
# Set environment variables
export CERT_FILE=./YourCertificate.p12
export PROFILE_FILE=./YourProfile.mobileprovision

# Run setup
./setup-signing.sh
```

The script will:
- Import the certificate to your keychain
- Install the provisioning profile
- Configure keychain access for automated builds

## Step 5: Configure Environment

After running the setup script, edit `.env` in the parent directory:

```bash
APPLE_TEAM_ID=XXXXXXXXXX
SIGNING_IDENTITY=Apple Distribution
PROVISIONING_PROFILE_NAME=MyApp App Store Distribution
```

## Finding Your Team ID

Your Team ID is visible in several places:

1. **Apple Developer Portal**: [Membership details](https://developer.apple.com/account/#!/membership)
2. **Keychain Access**: The certificate common name shows "(TEAMID)"
3. **The setup script**: It will detect and display your Team ID

## Troubleshooting

### "No signing certificate found"

The certificate isn't in the keychain:
```bash
# List available identities
security find-identity -v -p codesigning
```

If empty, re-run the setup script or manually import:
```bash
security import certificate.p12 -k ~/Library/Keychains/login.keychain-db -P "password" -T /usr/bin/codesign
```

### "Provisioning profile not found"

The profile isn't installed or the name doesn't match:
```bash
# List installed profiles
ls ~/Library/MobileDevice/Provisioning\ Profiles/
```

Verify the name in Xcode: **Xcode → Settings → Accounts → Manage Certificates**

### "Code signing blocked by keychain"

The keychain is locked. Either:
1. Set `KEYCHAIN_PASSWORD` in `.env` (for automated unlocking)
2. Or manually unlock before building:
```bash
security unlock-keychain ~/Library/Keychains/login.keychain-db
```

### "Profile doesn't match certificate"

The provisioning profile was created with a different certificate. Create a new profile using your current certificate.

## Renewing Certificates

Certificates expire after 1 year. To renew:

1. Create new certificate in Apple Developer Portal
2. Download and install
3. Update provisioning profiles to use new certificate
4. Re-run setup script with new files

## Security Notes

- **Never commit** `.p12`, `.mobileprovision`, or `.p8` files to git
- Use environment variables for sensitive values
- Consider using a dedicated CI/build keychain
- Store credentials securely (1Password, AWS Secrets Manager, etc.)
