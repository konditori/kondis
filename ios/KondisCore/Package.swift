// swift-tools-version: 6.0
import PackageDescription

// The app's platform-neutral logic: API models and client, formatting, translations and the
// calculations behind recording and strength training. It builds on Linux as well as Apple
// platforms, so `mise run core-test` checks it without a Mac.
let package = Package(
    name: "KondisCore",
    defaultLocalization: "en",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "KondisCore", targets: ["KondisCore"]),
    ],
    targets: [
        .target(name: "KondisCore"),
        .testTarget(
            name: "KondisCoreTests",
            dependencies: ["KondisCore"],
            resources: [.copy("Fixtures")]
        ),
    ]
)
