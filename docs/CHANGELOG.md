# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Several browsers at once**: every Chrome profile with the extension gets its own bridge on the next free port and registers itself in the bridge's state directory. The STDIO server finds all of them, names them after their Chrome profiles and routes calls; new tools `list_browsers` and `select_browser`, and an optional `browser` argument on every tool.
- `get_windows_and_tabs` marks the focused window (`focused`).
- Quality gate: `pnpm check` (size limits with an allowlist, lint, typecheck, tests).
- The popup warns when the extension's background still runs an older build than the popup, so after a rebuild you can see whether the extension still needs a reload.

### Changed

- GitHub Actions runs the full quality gate before merges into the default branch. Local pushes run the size check.

### Fixed

- Clicks by screenshot coordinates no longer land beside the target because of Chrome's "started debugging this browser" bar, which resizes the page when it appears and leaves. Screenshots wait until the page has settled, the debugger stays attached for a minute between calls so the bar does not flicker, and `chrome_computer` refuses coordinates when the page size differs from the last screenshot, or cannot be checked, and asks for a new one. Coordinates from a screenshot taken with `width`/`height` are refused too: the page had another size then.
- `chrome_screenshot` no longer returns a picture of the tab in front when you asked for a background tab. Full-page and element screenshots, and any screenshot while DevTools is open on the tab, now answer with an error that says to switch to the tab. A plain screenshot of a background tab works as before.
- "Cancel" on the debugger bar now stops the work in progress instead of letting its next command bring the bar back. Exception: text that `chrome_computer` was typing at that moment can still be typed again. A cancelled performance trace no longer blocks the tab: call `performance_stop_trace` once, then start a new one.
- Screenshots of one tab requested at the same time no longer come out at each other's `width`/`height`.
- `chrome_javascript` no longer hides program code, CSS, HTML or prose that merely contains `a = b; c = d` as "Cookie/query string data". Only text that is entirely shaped like a cookie or query string (`name=value; name=value`, `name=value&name=value`) is blocked, whatever the values contain; a `Cookie:` or `Set-Cookie:` value inside longer text is redacted in full, and `sessionid` parameters are redacted too.
- Registering the native host no longer drops extension ids that the manifest already allowed, and allows this checkout's unpacked builds, so a dev build keeps connecting after a reinstall of `mcp-chrome-bridge`.
- A second Chrome profile no longer fails to start its bridge because port 12306 is taken.
- The popup, the welcome page, the web editor and the quick panel use the port the bridge actually listens on, not 12306 or the saved preference.
- MCP clients keep their event stream (`GET /mcp`) open again. The bridge wrote the stream's headers before the MCP SDK could, so the SDK failed, the stream closed, and every client reconnected over and over, filling the native host's log.

## [v0.0.5]

### Improved

- **Image Compression**: Compress base64 images when using screenshot tool
- **Interactive Elements Detection Optimization**: Enhanced interactive elements detection tool with expanded search scope, now supports finding interactive div elements

## [v0.0.4]

### Added

- **STDIO Connection Support**: Added support for connecting to the MCP server via standard input/output (stdio) method
- **Console Output Capture Tool**: New `chrome_console` tool for capturing browser console output

## [v0.0.3]

### Added

- **Inject script tool**: For injecting content scripts into web page
- **Send command to inject script tool**: For sending commands to the injected script

## [v0.0.2]

### Added

- **Conditional Semantic Engine Initialization**: Smart cache-based initialization that only loads models when cached versions are available
- **Enhanced Model Cache Management**: Comprehensive cache management system with automatic cleanup and size limits
- **Windows Platform Compatibility**: Full support for Windows Chrome Native Messaging with registry-based manifest detection
- **Cache Statistics and Manual Management**: User interface for viewing cache stats and manual cache cleanup
- **Concurrent Initialization Protection**: Prevents duplicate initialization attempts across components

### Improved

- **Startup Performance**: Dramatically reduced startup time when no model cache exists (from ~3s to ~0.5s)
- **Memory Usage**: Optimized memory consumption through on-demand model loading
- **Cache Expiration Logic**: Intelligent cache expiration (14 days) with automatic cleanup
- **Error Handling**: Enhanced error handling for model initialization failures
- **Component Coordination**: Simplified initialization flow between semantic engine and content indexer

### Fixed

- **Windows Native Host Issues**: Resolved Node.js environment conflicts with multiple NVM installations
- **Race Condition Prevention**: Eliminated concurrent initialization attempts that could cause conflicts
- **Cache Size Management**: Automatic cleanup when cache exceeds 500MB limit
- **Model Download Optimization**: Prevents unnecessary model downloads during plugin startup

### Technical Improvements

- **ModelCacheManager**: Added `isModelCached()` and `hasAnyValidCache()` methods for cache detection
- **SemanticSimilarityEngine**: Added cache checking functions and conditional initialization logic
- **Background Script**: Implemented smart initialization based on cache availability
- **VectorSearchTool**: Simplified to passive initialization model
- **ContentIndexer**: Enhanced with semantic engine readiness checks

### Documentation

- Added comprehensive conditional initialization documentation
- Updated cache management system documentation
- Created troubleshooting guides for Windows platform issues

## [v0.0.1]

### Added

- **Core Browser Tools**: Complete set of browser automation tools for web interaction
  - **Click Tool**: Intelligent element clicking with coordinate and selector support
  - **Fill Tool**: Form filling with text input and selection capabilities
  - **Screenshot Tool**: Full page and element-specific screenshot capture
  - **Navigation Tools**: URL navigation and page interaction utilities
  - **Keyboard Tool**: Keyboard input simulation and hotkey support

- **Vector Search Engine**: Advanced semantic search capabilities
  - **Content Indexing**: Automatic indexing of browser tab content
  - **Semantic Similarity**: AI-powered text similarity matching
  - **Vector Database**: Efficient storage and retrieval of embeddings
  - **Multi-language Support**: Comprehensive multilingual text processing

- **Native Host Integration**: Seamless communication with external applications
  - **Chrome Native Messaging**: Bidirectional communication channel
  - **Cross-platform Support**: Windows, macOS, and Linux compatibility
  - **Message Protocol**: Structured messaging system for tool execution

- **AI Model Integration**: State-of-the-art language models for semantic processing
  - **Transformer Models**: Support for multiple pre-trained models
  - **ONNX Runtime**: Optimized model inference with WebAssembly
  - **Model Management**: Dynamic model loading and switching
  - **Performance Optimization**: SIMD acceleration and memory pooling

- **User Interface**: Intuitive popup interface for extension management
  - **Model Selection**: Easy switching between different AI models
  - **Status Monitoring**: Real-time initialization and download progress
  - **Settings Management**: User preferences and configuration options
  - **Cache Management**: Visual cache statistics and cleanup controls

### Technical Foundation

- **Extension Architecture**: Robust Chrome extension with background scripts and content injection
- **Worker-based Processing**: Offscreen document for heavy computational tasks
- **Memory Management**: LRU caching and efficient resource utilization
- **Error Handling**: Comprehensive error reporting and recovery mechanisms
- **TypeScript Implementation**: Full type safety and modern JavaScript features

### Initial Features

- Multi-tab content analysis and search
- Real-time semantic similarity computation
- Automated web page interaction
- Cross-platform native messaging
- Extensible tool framework for future enhancements
