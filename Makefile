.PHONY: build-macos run

# Build the minified macOS (Apple silicon) app into ../VSCode-darwin-arm64
build-macos:
	pnpm run gulp vscode-darwin-arm64-min

# Open the built app
run:
	open "../VSCode-darwin-arm64/Code - OSS.app"
