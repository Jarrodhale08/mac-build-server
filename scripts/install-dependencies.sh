#!/bin/bash

# ============================================================================
# Mac Build Server Dependencies Installation
# ============================================================================
#
# This script installs all required software for the iOS build server.
#
# Usage:
#   ./install-dependencies.sh
#
# ============================================================================

set -e

echo ""
echo "╔═══════════════════════════════════════════════════════════════════╗"
echo "║       Installing iOS Build Server Dependencies                     ║"
echo "╚═══════════════════════════════════════════════════════════════════╝"
echo ""

# Check if running on macOS
if [[ "$(uname)" != "Darwin" ]]; then
    echo "❌ Error: This script must be run on macOS"
    exit 1
fi

# ============================================================================
# Homebrew
# ============================================================================
echo "Checking Homebrew..."
if ! command -v brew &> /dev/null; then
    echo "Installing Homebrew..."
    /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
else
    echo "✅ Homebrew installed"
fi

# ============================================================================
# Xcode
# ============================================================================
echo ""
echo "Checking Xcode..."
if ! command -v xcodebuild &> /dev/null; then
    echo "❌ Xcode is not installed"
    echo ""
    echo "Please install Xcode from the Mac App Store:"
    echo "  https://apps.apple.com/app/xcode/id497799835"
    echo ""
    echo "After installing, run:"
    echo "  sudo xcode-select --install"
    echo "  sudo xcodebuild -license accept"
    exit 1
else
    XCODE_VERSION=$(xcodebuild -version | head -1)
    echo "✅ $XCODE_VERSION"
fi

# Accept Xcode license
echo "Accepting Xcode license..."
sudo xcodebuild -license accept 2>/dev/null || true

# Install command line tools if needed
if ! xcode-select -p &> /dev/null; then
    echo "Installing Xcode Command Line Tools..."
    xcode-select --install
    echo "Please complete the installation dialog, then run this script again."
    exit 0
else
    echo "✅ Xcode Command Line Tools installed"
fi

# ============================================================================
# Node.js
# ============================================================================
echo ""
echo "Checking Node.js..."
if ! command -v node &> /dev/null; then
    echo "Installing Node.js..."
    brew install node
else
    NODE_VERSION=$(node --version)
    echo "✅ Node.js $NODE_VERSION"

    # Check version is 18+
    NODE_MAJOR=$(echo $NODE_VERSION | cut -d. -f1 | tr -d 'v')
    if [ "$NODE_MAJOR" -lt 18 ]; then
        echo "⚠️  Node.js 18+ required. Upgrading..."
        brew upgrade node
    fi
fi

# ============================================================================
# CocoaPods
# ============================================================================
echo ""
echo "Checking CocoaPods..."
if ! command -v pod &> /dev/null; then
    echo "Installing CocoaPods..."
    sudo gem install cocoapods
    pod setup
else
    POD_VERSION=$(pod --version)
    echo "✅ CocoaPods $POD_VERSION"
fi

# ============================================================================
# Fastlane
# ============================================================================
echo ""
echo "Checking Fastlane..."
if ! command -v fastlane &> /dev/null; then
    echo "Installing Fastlane..."
    brew install fastlane
else
    FASTLANE_VERSION=$(fastlane --version | head -1)
    echo "✅ Fastlane installed"
fi

# ============================================================================
# Git
# ============================================================================
echo ""
echo "Checking Git..."
if ! command -v git &> /dev/null; then
    echo "Installing Git..."
    brew install git
else
    GIT_VERSION=$(git --version)
    echo "✅ $GIT_VERSION"
fi

# ============================================================================
# Watchman (for React Native)
# ============================================================================
echo ""
echo "Checking Watchman..."
if ! command -v watchman &> /dev/null; then
    echo "Installing Watchman..."
    brew install watchman
else
    echo "✅ Watchman installed"
fi

# ============================================================================
# npm packages
# ============================================================================
echo ""
echo "Installing npm packages..."
cd "$(dirname "$0")/.."
npm install

# ============================================================================
# Create directories
# ============================================================================
echo ""
echo "Creating directories..."
mkdir -p /tmp/ios-builds
mkdir -p logs
echo "✅ Directories created"

# ============================================================================
# Summary
# ============================================================================
echo ""
echo "╔═══════════════════════════════════════════════════════════════════╗"
echo "║  Installation Complete!                                            ║"
echo "╠═══════════════════════════════════════════════════════════════════╣"
echo "║                                                                    ║"
echo "║  Installed:                                                        ║"
echo "║    ✅ Xcode                                                        ║"
echo "║    ✅ Node.js                                                      ║"
echo "║    ✅ CocoaPods                                                    ║"
echo "║    ✅ Fastlane                                                     ║"
echo "║    ✅ Git                                                          ║"
echo "║    ✅ Watchman                                                     ║"
echo "║    ✅ npm packages                                                 ║"
echo "║                                                                    ║"
echo "║  Next steps:                                                       ║"
echo "║    1. Run signing setup: cd signing && ./setup-signing.sh          ║"
echo "║    2. Edit .env with your credentials                              ║"
echo "║    3. Start server: npm start                                      ║"
echo "║                                                                    ║"
echo "╚═══════════════════════════════════════════════════════════════════╝"
echo ""
