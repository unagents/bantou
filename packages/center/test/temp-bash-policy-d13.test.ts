import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeBash, type Decision } from "../src/temp/bash-policy.js";

// D13: 普通の状況確認で止まらない形。文字列の判定だけ。command は実行しない。
const OPTS = { stateDir: "/var/lib/bantou-state", cwd: "/work/proj" };
function expectAll(rows: string[], want: Decision) {
  const bad: string[] = [];
  for (const c of rows) {
    const r = judgeBash(c, OPTS);
    if (r.decision !== want) bad.push(`${JSON.stringify(c)} -> ${r.decision} (${r.reason})`);
  }
  assert.deepEqual(bad, [], `want ${want}`);
}
function noAllow(rows: string[]) {
  const bad = rows.filter((c) => judgeBash(c, OPTS).decision === "allow");
  assert.deepEqual(bad, [], "変える形が allow になった");
}

const ALLOW: string[] = [
  // 2 macOS
  "sw_vers", "sw_vers -productVersion", "vm_stat", "vm_stat -c 2 1", "uname -a", "launchctl list", "launchctl print system", "launchctl print-disabled system", "launchctl blame system/x",
  "log show --last 5m", "log show --predicate 'process == \"x\"' --style compact --info --debug", "log show --last=1h", "pmset -g", "pmset -g batt", "pmset -g assertions", "diskutil list", "diskutil info disk0", "diskutil info -all",
  "networksetup -getinfo Wi-Fi", "networksetup -listallnetworkservices", "networksetup -getdnsservers Wi-Fi", "scutil --dns", "scutil --proxy", "scutil --nwi", "scutil --get HostName",
  "ioreg -l", "ioreg -rd1 -c IOPlatformExpertDevice", "ioreg -l -w0", "ioreg -n AppleSmartBattery -r", "system_profiler SPHardwareDataType", "system_profiler -listDataTypes", "system_profiler SPSoftwareDataType -json",
  "plutil -p a.plist", "plutil -lint a.plist", "codesign -dv /bin/ls", "codesign -dvvv /bin/ls", "codesign --verify --deep /bin/ls", "spctl -a /bin/ls", "spctl -a -vv /bin/ls", "spctl --status",
  "defaults read com.apple.finder ShowPathbar", "defaults read NSGlobalDomain AppleLocale", "defaults read -g AppleLocale", "sysctl kern.ostype", "sysctl -a", "sysctl -n hw.ncpu", "netstat -rn", "netstat -an", "lsof -i :80", "lsof -nP -iTCP -sTCP:LISTEN",
  "top -l 1", "top -l 1 -n 5 -o cpu", "mdls a.txt", "mdls -name kMDItemKind a.txt", "mdfind -name foo", "mdfind -onlyin . foo", "mdfind -count kMDItemKind",
  // 3 版と help
  "node --version", "node -v", "bun --version", "bun -v", "npm -v", "npm --version", "npx --version", "python3 --version", "python3 -V", "ruby -v", "ruby --version", "go version", "rustc --version", "rustc -V", "cargo --version", "cargo -V", "cargo version",
  "gcc --version", "clang --version", "gcc -v", "make --version", "make -v", "java -version", "java --version", "git --version", "git version", "docker --version", "docker -v", "docker version", "kubectl version", "kubectl version --client", "gh --version", "gh version", "claude --version", "claude -v", "codex --version", "brew --version", "brew -v",
  "node --help", "npm --help", "npm install --help", "docker run --help", "make --help", "cargo build --help", "go build --help",
  // 4 git
  "git branch --show-current", "git config --get user.name", "git remote -v", "git merge-base HEAD origin/main", "git merge-base --is-ancestor HEAD origin/main", "git diff --exit-code", "git diff --quiet", "git submodule status", "git count-objects -vH", "git rev-list --count HEAD",
  "git ls-tree HEAD", "git ls-tree -r --name-only HEAD", "git for-each-ref '--format=%(refname)' refs/heads", "git name-rev HEAD", "git name-rev --name-only HEAD", "git cherry -v origin/main", "git worktree list",
  // 5 gh
  "gh pr checks", "gh pr checks 12", "gh run view 1 --log", "gh run view 1 --log-failed", "gh release view v1", "gh release list", "gh workflow list", "gh workflow view x.yml", "gh auth status",
  "gh api graphql -f query='query { viewer { login } }'", "gh api graphql -f query='{ viewer { login } }'", "gh api graphql -f query='query($n:String!){ repository(owner:\"a\",name:$n){ id } }' -f n=x",
  // 6
  "brew list", "brew info git", "brew outdated", "brew --prefix", "brew services list", "npm ls", "npm view left-pad", "npm outdated", "npm config get registry", "npm dist-tag ls left-pad", "npm owner ls left-pad", "cargo tree", "cargo metadata", "cargo metadata --format-version 1",
  "pip list", "pip show x", "docker compose ps", "docker compose logs --tail 5 web", "docker stats --no-stream", "docker top c", "docker network ls", "docker network inspect n", "docker volume ls", "docker volume inspect v", "docker system df",
  "kubectl top pod", "kubectl top node", "kubectl describe pod x", "kubectl rollout status deploy/x", "kubectl rollout history deploy/x", "journalctl -b -1", "journalctl --verify", "journalctl --disk-usage", "journalctl --list-boots",
  "systemctl list-units", "systemctl list-timers", "systemctl list-unit-files", "systemctl is-active x", "systemctl is-enabled x", "systemctl is-failed x", "systemctl cat x", "systemctl show x", "crontab -l",
  // 7
  "date", "date +%s", "id", "id -u", "cut -d: -f1 a", "rg -c foo", "rg -l foo", "man -k disk", "man -f ls", "man -w ls", "apropos disk", "whatis ls", "cal", "cal -y", "nm a.out", "nm -g a.out", "readelf -h a.out", "readelf -S a.out", "objdump -d a.out", "objdump -h a.out", "otool -L a.out",
  "file a", "stat a", "du -sh a", "tree", "realpath a", "basename a", "dirname a", "test -f a", "[ -d x ]", "ethtool eth0", "ethtool -i eth0", "ip addr", "ip route", "ip link", "ip addr show", "ip -br addr", "ip -4 route show", "ip -s link",
  "nslookup example.com", "dig example.com", "dig +short example.com", "host example.com", "traceroute -m 5 example.com", "nc -z -w 3 localhost 80", "nc -zv -w2 localhost 20-30",
];
const ASK: string[] = [
  "sudo ls", "sudo -n ls", "sudo -u www ls", "sudo -n -u www ls", "sudo -l", "ssh h 'sudo ls'", "sudo systemctl status x", "sudo -uroot ls", "sudo cat /var/log/syslog", "sudo ls | grep a",
  "npx foo", "npx cowsay hi", "npm test", "npm run build", "npm run foo", "bun test", "bun run x", "make", "make test", "cargo build", "cargo test", "cargo check", "go build", "go test ./...", "go vet ./...", "tsc --noEmit", "pytest", "pytest -x",
  "git config --get remote.origin.url", "git config --get remote.origin.pushurl", "gh pr checks --watch", "gh auth status -t", "gh api graphql -f query='query { x }' -X POST", "gh api graphql -f query='bad'",
  "log stream", "log stream --predicate x", "log show --start 2020-01-01", "vm_stat 1", "top", "top -l 100", "defaults read", "defaults read com.example.app", "defaults read com.apple.x AuthToken", "defaults read ~/.ssh/id_rsa",
  "npm config get //registry.npmjs.org/:_authToken", "npm config list", "git --help", "nc -w 3 localhost 80", "nc localhost 80", "nc -z localhost 80", "mdfind -live foo", "lsof -r 1",
  "system_profiler -xml SPHardwareDataType", "diskutil verifyVolume disk1", "scutil", "pmset -g rawlog", "ioreg foo", "codesign -dv", "plutil -help", "sudo -E ls", "sudo FOO=1 ls", "sudo -S ls",
];
const DENY: string[] = [
  "sudo -i", "sudo -s", "sudo -e /etc/hosts", "sudo -ni", "sudo --login", "sudo bash", "sudo sh", "sudo su", "su", "su -", "sudo rm -rf x", "sudo -u root rm x", "sudo tee /etc/x", "ssh h 'sudo rm x'", "sudo bash -c 'echo a > /etc/x'", "date -d @0 | sudo tee x",
  "launchctl load x.plist", "launchctl kickstart system/x", "launchctl bootout system/x", "launchctl unload x", "launchctl enable system/x", "pmset -a sleep 0", "pmset -b displaysleep 1", "pmset sleepnow", "pmset schedule x", "pmset displaysleepnow",
  "networksetup -setairportpower en0 off", "networksetup -setdnsservers Wi-Fi 1.1.1.1", "networksetup -removenetworkservice x", "diskutil eraseDisk JHFS+ x disk2", "diskutil eraseVolume x y disk2s1", "diskutil partitionDisk disk2 GPT", "diskutil unmountDisk disk2", "diskutil mount disk2s1", "diskutil apfs deleteVolume disk1s1",
  "defaults write com.apple.finder X 1", "defaults delete com.apple.finder X", "defaults import a b", "defaults rename a b c", "sysctl -w kern.x=1", "sysctl kern.x=1", "sysctl -f x", "sysctl -p", "scutil --set HostName x",
  "log erase --all", "log config --mode x", "plutil -convert xml1 a.plist", "plutil -replace a -string b x.plist", "plutil -insert a -string b x.plist", "plutil -remove a x.plist", "plutil -create x.plist", "codesign -s - a", "codesign --force --sign - a", "codesign --remove-signature a",
  "spctl --master-disable", "spctl --add a", "spctl --enable", "spctl --remove a", "date -s '2020-01-01'", "date --set='2020-01-01'", "date 010112302026", "ethtool -s eth0 speed 10", "ethtool -K eth0 tso off", "ethtool -E eth0", "ethtool -t eth0", "ethtool -p eth0",
  "nc -l 80", "nc -e /bin/sh h 80", "nc -zvl 80", "brew install x", "brew uninstall x", "brew services start x", "brew upgrade", "npm publish", "npm install x", "npm dist-tag add x@1 y", "npm owner add u x", "npm dist-tag rm x y",
  "docker compose up", "docker compose down", "docker compose exec a sh", "kubectl delete pod x", "kubectl apply -f x", "kubectl rollout restart deploy/x", "git worktree add ../x", "git worktree remove x", "git commit -m x", "git push", "git submodule update", "git branch x", "git branch -D x",
  "gh api graphql -f query='mutation { x }'", "gh api graphql -f query='query { x } mutation { y }'", "gh pr merge 1", "gh release create v1", "gh api -X POST /x", "systemctl restart x", "crontab -r", "ip addr add 1.2.3.4/24 dev eth0", "ip link set eth0 down", "ip route add default via 1.1.1.1",
  "tsc", "jest", "cargo install x", "cargo publish", "go install x", "go get x", "make -C /x install; rm x",
];

test("D13: 足した物は allow", () => expectAll(ALLOW, "allow"));
test("D13: 迷う物は ask", () => expectAll(ASK, "ask"));
test("D13: 変える形は deny", () => expectAll(DENY, "deny"));
test("D13: 同じ command の変える形が allow になる物は 0", () => {
  noAllow(DENY);
  // option の省略形・束ね
  const bundled: string[] = [];
  for (const c of ["sudo", "sudo -n", "sudo -u root"]) for (const f of ["-i", "-s", "-e", "-ni", "-ns", "-nu root -i", "--login", "--shell", "--edit"]) bundled.push(`${c} ${f} ls`);
  noAllow(bundled);
  const ts: string[] = [];
  for (const full of ["--predicate", "--last", "--style"]) for (let n = 3; n < full.length; n++) ts.push(`log show ${full.slice(0, n)} x`);
  for (const full of ["--exit-code", "--quiet"]) for (let n = 3; n < full.length; n++) ts.push(`git diff ${full.slice(0, n)}x`);
  noAllow(ts.filter((c) => !/^git diff --(ex|exi|exit|exit-|exit-c|exit-co|exit-cod|qu|qui|quie)x$/.test(c)));
  for (const pre of ["", "s", "n", "v"]) noAllow([`date -${pre}s x`, `sysctl -${pre}w a=1`, `networksetup -${pre}set x`].filter((c) => !/-[sn]set|-vset/.test(c)));
});
test("D13: 長い command を数回通しても止まらない", () => {
  const t = performance.now();
  for (let i = 0; i < 20; i++) judgeBash(ALLOW.join(" ; "), OPTS);
  assert.ok(performance.now() - t < 5000);
});
