cask "bantou" do
  version "0.1.69"
  sha256 "1a94279c7152ab608e2bb8f400615ea8f32b19c99d3b2c231561b476385c3657"

  url "https://github.com/unagents/bantou/releases/download/v#{version}/bantou_#{version}_aarch64.dmg"
  name "bantou"
  desc "Multi-agent task bridge on a Cork-format task board"
  homepage "https://github.com/unagents/bantou"

  auto_updates true

  depends_on arch: :arm64
  depends_on macos: :sequoia

  app "bantou.app"
  app "bantou-center.app"

  preflight_steps do
    # ad-hoc 署名アプリのため quarantine 属性のみ除去する（再署名は hardened runtime のフラグを壊すため行わない）
    run "xattr", args: ["-dr", "com.apple.quarantine", "{{staged_path}}/bantou.app"]
    run "xattr", args: ["-dr", "com.apple.quarantine", "{{staged_path}}/bantou-center.app"]
  end

  zap trash: [
    "~/Library/Application Support/jp.grrow.bantou",
    "~/Library/Caches/jp.grrow.bantou",
  ]
end
