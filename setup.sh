#!/bin/bash
set -e

echo "=== Telegram MCP Setup ==="

# Check Node.js
if ! command -v node &> /dev/null; then
  echo "❌ Node.js not found. Install Node.js 20+ first."
  exit 1
fi

NODE_VERSION=$(node -v | sed 's/v//' | cut -d. -f1)
if [ "$NODE_VERSION" -lt 20 ]; then
  echo "❌ Node.js 20+ required (found v$(node -v))"
  exit 1
fi
echo "✅ Node.js $(node -v)"

# Install dependencies
echo "📦 Installing dependencies..."
npm install

# Create .env
if [ ! -f .env ]; then
  cp .env.example .env
  echo ""
  echo "📝 Created .env from template."
  echo "   Edit .env and add your Telegram bot token:"
  echo "   nano .env"
else
  echo "✅ .env already exists"
fi

# Create stickers.json if missing
if [ ! -f stickers.json ]; then
  cp stickers.example.json stickers.json
  echo "📝 Created stickers.json from example (edit to add your own stickers)"
fi

# Optionally install systemd service
echo ""
read -p "Install as systemd service? (y/N) " -n 1 -r
echo
if [[ $REPLY =~ ^[Yy]$ ]]; then
  SERVICE_FILE="/etc/systemd/system/telegram-mcp.service"
  WORK_DIR="$(pwd)"
  sudo tee "$SERVICE_FILE" > /dev/null << SVCEOF
[Unit]
Description=Telegram MCP Server
After=network.target

[Service]
Type=simple
WorkingDirectory=$WORK_DIR
ExecStart=$(which node) server.js
EnvironmentFile=$WORK_DIR/.env
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
SVCEOF
  sudo systemctl daemon-reload
  sudo systemctl enable telegram-mcp
  echo "✅ Systemd service installed. Start with: sudo systemctl start telegram-mcp"
fi

echo ""
echo "🚀 Done! Run manually with: ./start.sh"
