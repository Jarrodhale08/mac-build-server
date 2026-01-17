#!/bin/bash

# ============================================================================
# iOS Code Signing Setup Script
# ============================================================================
#
# This script sets up code signing certificates and provisioning profiles
# for automated iOS builds.
#
# Usage:
#   ./setup-signing.sh
#
# Prerequisites:
#   - Distribution certificate (.p12 file)
#   - Provisioning profile (.mobileprovision file)
#   - Login keychain password
#
# ============================================================================

set -e

echo ""
echo "╔═══════════════════════════════════════════════════════════════════╗"
echo "║            iOS Code Signing Setup                                  ║"
echo "╚═══════════════════════════════════════════════════════════════════╝"
echo ""

# Configuration
KEYCHAIN_NAME="login.keychain-db"
KEYCHAIN_PATH="$HOME/Library/Keychains/$KEYCHAIN_NAME"
PROFILES_DIR="$HOME/Library/MobileDevice/Provisioning Profiles"

# Check for required files
check_files() {
    echo "Checking for required files..."

    if [ -z "$CERT_FILE" ]; then
        # Look for .p12 files in current directory
        CERT_FILE=$(ls -1 *.p12 2>/dev/null | head -1)
    fi

    if [ -z "$CERT_FILE" ] || [ ! -f "$CERT_FILE" ]; then
        echo "❌ Error: No .p12 certificate file found"
        echo ""
        echo "Please either:"
        echo "  1. Place your .p12 file in this directory"
        echo "  2. Set CERT_FILE environment variable"
        echo ""
        echo "To export from Keychain Access:"
        echo "  1. Open Keychain Access"
        echo "  2. Select 'login' keychain"
        echo "  3. Find your 'Apple Distribution' certificate"
        echo "  4. Right-click → Export"
        echo "  5. Save as .p12 format"
        exit 1
    fi

    echo "✅ Certificate file: $CERT_FILE"

    if [ -z "$PROFILE_FILE" ]; then
        # Look for .mobileprovision files in current directory
        PROFILE_FILE=$(ls -1 *.mobileprovision 2>/dev/null | head -1)
    fi

    if [ -z "$PROFILE_FILE" ] || [ ! -f "$PROFILE_FILE" ]; then
        echo "⚠️  Warning: No .mobileprovision file found"
        echo "   You can download it from Apple Developer Portal later"
    else
        echo "✅ Provisioning profile: $PROFILE_FILE"
    fi

    echo ""
}

# Get certificate password
get_cert_password() {
    if [ -z "$CERT_PASSWORD" ]; then
        echo "Enter certificate password (for $CERT_FILE):"
        read -s CERT_PASSWORD
        echo ""
    fi
}

# Get keychain password
get_keychain_password() {
    if [ -z "$KEYCHAIN_PASSWORD" ]; then
        echo "Enter macOS login password (for keychain access):"
        read -s KEYCHAIN_PASSWORD
        echo ""
    fi
}

# Import certificate to keychain
import_certificate() {
    echo "Importing certificate to keychain..."

    # Unlock keychain
    security unlock-keychain -p "$KEYCHAIN_PASSWORD" "$KEYCHAIN_PATH" 2>/dev/null || {
        echo "❌ Failed to unlock keychain. Check your password."
        exit 1
    }

    # Import certificate
    security import "$CERT_FILE" \
        -k "$KEYCHAIN_PATH" \
        -P "$CERT_PASSWORD" \
        -T /usr/bin/codesign \
        -T /usr/bin/productsign \
        -T /usr/bin/security 2>/dev/null || {
        echo "⚠️  Certificate may already exist in keychain"
    }

    # Allow codesign to access the keychain item without prompting
    security set-key-partition-list \
        -S "apple-tool:,apple:" \
        -s \
        -k "$KEYCHAIN_PASSWORD" \
        "$KEYCHAIN_PATH" 2>/dev/null || {
        echo "⚠️  Could not set partition list (may require manual confirmation)"
    }

    echo "✅ Certificate imported"
    echo ""
}

# Install provisioning profile
install_profile() {
    if [ -n "$PROFILE_FILE" ] && [ -f "$PROFILE_FILE" ]; then
        echo "Installing provisioning profile..."

        # Create profiles directory if it doesn't exist
        mkdir -p "$PROFILES_DIR"

        # Copy profile
        cp "$PROFILE_FILE" "$PROFILES_DIR/"

        echo "✅ Provisioning profile installed"
        echo ""
    fi
}

# Verify installation
verify_installation() {
    echo "Verifying installation..."
    echo ""

    # Check for signing identities
    echo "Available signing identities:"
    security find-identity -v -p codesigning | head -10
    echo ""

    # Check for provisioning profiles
    echo "Installed provisioning profiles:"
    ls -la "$PROFILES_DIR"/*.mobileprovision 2>/dev/null | head -5 || echo "  (none found)"
    echo ""

    # Get team ID from certificate
    TEAM_ID=$(security find-certificate -c "Apple Distribution" -p 2>/dev/null | \
        openssl x509 -noout -subject 2>/dev/null | \
        grep -oE '\([A-Z0-9]{10}\)' | tr -d '()' | head -1)

    if [ -n "$TEAM_ID" ]; then
        echo "✅ Detected Team ID: $TEAM_ID"
        echo ""
        echo "Add this to your .env file:"
        echo "  APPLE_TEAM_ID=$TEAM_ID"
    fi

    echo ""
}

# Create .env template
create_env_template() {
    if [ ! -f "../.env" ]; then
        echo "Creating .env template..."
        cat > "../.env" << 'EOF'
# iOS Build Server Configuration

# Server
IOS_BUILD_SERVER_PORT=3001
IOS_BUILD_SERVER_TOKEN=your-secret-token

# Apple Signing
APPLE_TEAM_ID=XXXXXXXXXX
SIGNING_IDENTITY=Apple Distribution
PROVISIONING_PROFILE_NAME=Your Profile Name

# App Store Connect (for Fastlane upload)
APPLE_ID=your-apple-id@email.com
APP_STORE_CONNECT_ISSUER_ID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
APP_STORE_CONNECT_KEY_ID=XXXXXXXXXX
APP_STORE_CONNECT_KEY_PATH=./AuthKey.p8

# GitHub (for private repos)
GITHUB_TOKEN=ghp_xxxxxxxxxxxxx
EOF
        echo "✅ Created .env template"
        echo "   Please edit .env with your actual values"
        echo ""
    fi
}

# Main
main() {
    check_files
    get_cert_password
    get_keychain_password
    import_certificate
    install_profile
    verify_installation
    create_env_template

    echo "╔═══════════════════════════════════════════════════════════════════╗"
    echo "║  Setup Complete!                                                   ║"
    echo "╠═══════════════════════════════════════════════════════════════════╣"
    echo "║                                                                    ║"
    echo "║  Next steps:                                                       ║"
    echo "║    1. Edit .env with your Team ID and profile name                 ║"
    echo "║    2. Download provisioning profile from Apple Developer Portal    ║"
    echo "║    3. Run the build server: npm start                              ║"
    echo "║                                                                    ║"
    echo "╚═══════════════════════════════════════════════════════════════════╝"
}

main
