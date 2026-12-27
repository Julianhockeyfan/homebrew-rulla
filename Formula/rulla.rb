class Rulla < Formula
  desc "Local smart home control for Home Assistant, Homebridge, Hue and Shelly"
  homepage "https://github.com/Julianhockeyfan/homebrew-rulla"
  url "https://github.com/Julianhockeyfan/homebrew-rulla/releases/download/v1.0.0/rulla-1.0.0.tgz"
  sha256 "0000000000000000000000000000000000000000000000000000000000000000"
  license "MIT"

  depends_on "node"

  def install
    system "npm", "install", *std_npm_args
    bin.install_symlink libexec.glob("bin/*")
  end

  def caveats
    <<~EOS
      Dienst starten:  brew services start rulla
      Danach öffnen:   http://127.0.0.1:4663
    EOS
  end

  service do
    run [opt_bin/"rulla", "serve"]
    keep_alive true
    log_path var/"log/rulla.log"
    error_log_path var/"log/rulla.log"
  end

  test do
    port = free_port
    ENV["RULLA_CONFIG_DIR"] = testpath/"config"
    assert_match version.to_s, shell_output("#{bin}/rulla --version")

    pid = spawn bin/"rulla", "serve", "--port", port.to_s
    begin
      output = shell_output("curl --silent --retry 10 --retry-connrefused --retry-delay 1 " \
                            "http://127.0.0.1:#{port}/api/health")
      assert_match "\"ok\":true", output
    ensure
      Process.kill "TERM", pid
      Process.wait pid
    end
  end
end
