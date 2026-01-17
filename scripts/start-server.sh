#!/bin/bash

# ============================================================================
# Start Mac Build Server
# ============================================================================
#
# This script starts the iOS build server with proper environment setup.
#
# Usage:
#   ./start-server.sh
#
# ============================================================================

set -e

# Get script directory
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SERVER_DIR="$(dirname "$SCRIPT_DIR")"

cd "$SERVER_DIR"

# Load environment variables
if [ -f ".env" ]; then
    export $(cat .env | grep -v '^#' | xargs)
fi

# Check Node.js
if ! command -v node &> /dev/null; then
    echo "❌ Node.js is not installed"
    echo "Run: ./scripts/install-dependencies.sh"
    exit 1
fi

# Check if npm modules are installed
if [ ! -d "node_modules" ]; then
    echo "Installing npm packages..."
    npm install
fi

# Ensure directories exist
mkdir -p /tmp/ios-builds
mkdir -p logs

# Check signing setup
if [ -z "$APPLE_TEAM_ID" ]; then
    echo "⚠️  Warning: APPLE_TEAM_ID not set"
    echo "   Builds will fail without code signing configuration"
    echo "   Run: cd signing && ./setup-signing.sh"
    echo ""
fi

# Unlock keychain for automated builds
if [ -n "$KEYCHAIN_PASSWORD" ]; then
    security unlock-keychain -p "$KEYCHAIN_PASSWORD" ~/Library/Keychains/login.keychain-db 2>/dev/null || true
fi

# Start server
echo "Starting Mac iOS Build Server..."
echo ""
node server.js
