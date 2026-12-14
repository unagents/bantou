findSessionUrl("Remote Control https://claude.ai/code/session_TESTID_123 ready\n")
  => "https://claude.ai/code/session_TESTID_123"

windowConnected("Remote Control https://claude.ai/code/session_TESTID_123 ready\n")
  => true

findSessionUrl("https://claude.ai/code/session_TESTID_123")
  => null

windowConnected("https://claude.ai/code/session_TESTID_123")
  => false

findSessionUrl("see https://claude.ai/code/session_TESTID_123?x=1 now")
  => "https://claude.ai/code/session_TESTID_123"

windowConnected("see https://claude.ai/code/session_TESTID_123?x=1 now")
  => true

findSessionUrl("/remote-control is active")
  => null

windowConnected("/remote-control is active")
  => true

findSessionUrl("nothing here")
  => null

windowConnected("nothing here")
  => false

findSessionUrl("a https://claude.ai/code/session_TESTID_123\nb https://claude.ai/code/session_SECOND9 \n")
  => "https://claude.ai/code/session_SECOND9"

windowConnected("a https://claude.ai/code/session_TESTID_123\nb https://claude.ai/code/session_SECOND9 \n")
  => true

extractUrls("Session: https://claude.ai/code/session_TESTID_123\nEnvironment: https://claude.ai/x?environment=env_ABC123&y=1")
  => {
      "sessionUrl": "https://claude.ai/code/session_TESTID_123",
      "environmentUrl": "https://claude.ai/x?environment=env_ABC123&y=1"
     }

extractUrls("no urls")
  => {}

extractUrls("https://claude.ai/code/session_TESTID_123")
  => {
      "sessionUrl": "https://claude.ai/code/session_TESTID_123"
     }

detectConnected("Connected")
  => true

detectConnected("Connected to x")
  => true

detectConnected("Disconnected")
  => false

detectConnected("xConnected")
  => false

findLoginUrl("https://claude.com/cai/oauth/authorize?code=true&client_id=FAKE-ID&response_type=code&state=FAKE_STATE\n\n")
  => "https://claude.com/cai/oauth/authorize?code=true&client_id=FAKE-ID&response_type=code&state=FAKE_STATE"

findLoginUrl("https://claude.com/cai/oauth/authorize?code=true&client_id=F\nAKE-ID&response_type=code&state=FAKE_STATE\n\n")
  => "https://claude.com/cai/oauth/authorize?code=true&client_id=FAKE-ID&response_type=code&state=FAKE_STATE"

findLoginUrl("https://claude.com/cai/oauth/authorize?code=true&client_id=FAKE-ID&response_type=code&state=FAKE_STATE")
  => null

findLoginUrl("https://claude.com/cai/oauth/authorize?code=tr")
  => null

findLoginUrl("If the browser didn't open, visit:\n\nhttps://claude.ai/oauth/authorize?FAKE_VALUE_FAKE_VALUE_FAKE_VALUE_FAKE_VALUE\n\nPaste code here if prompted > ")
  => "https://claude.ai/oauth/authorize?FAKE_VALUE_FAKE_VALUE_FAKE_VALUE_FAKE_VALUE"

findLoginUrl("https://evil.example/oauth/authorize?x=1\n\n")
  => null

detectAuthEvent("Please run /login")
  => {
      "kind": "login_required"
     }

detectAuthEvent("Couldn't save your login. If your Mac's keychain is locked")
  => {
      "kind": "save_failed"
     }

detectAuthEvent("Login successful")
  => {
      "kind": "success"
     }

detectAuthEvent("Invalid code")
  => {
      "kind": "invalid_code"
     }

detectAuthEvent("Could't ave yo login.IfyourMac'skeyhainislocked")
  => {
      "kind": "save_failed"
     }

detectAuthEvent("Pleaserun/login")
  => {
      "kind": "login_required"
     }

detectAuthEvent("Login successful Please run /login")
  => {
      "kind": "success"
     }

detectAuthEvent("unrelated text")
  => null

fuzzyIndexOf("abcdefgh", "cdef", 0)
  => 2

fuzzyIndexOf("abcdefgh", "cxef", 1)
  => -1

fuzzyIndexOf("abcdefgh", "cxef", 0)
  => -1

fuzzyIndexOf("abc", "a b c", 0)
  => 0

fuzzyIndexOf("abc", "", 2)
  => -1

constants
  => {
      "TRUST_PROMPT_TEXT": "Yes, I trust this folder",
      "TRUST_PROMPT_DROPS": 4,
      "CONSENT_PROMPT": "Enable Remote Control? (y/n)",
      "AUTH_TAIL": 400
     }

trust fuzzyIndexOf("❯ 1. Yes, I trust this folder\n  2. No, exit") >= 0
  => true

trust fuzzyIndexOf("1.Yes,Itrustthisfolder") >= 0
  => true

trust fuzzyIndexOf("Ye, I tust this folder") >= 0
  => true

trust fuzzyIndexOf("Yes, I do not know") >= 0
  => false

supervisor trace (autoConsent=true)
  => [
      {
       "after": "consent prompt",
       "state": "starting",
       "sessionUrl": null,
       "auth": "ok",
       "loginUrl": null,
       "loginError": null,
       "inputs": [
        "y\r"
       ],
       "unlocks": []
      },
      {
       "after": "consent prompt again (only once)",
       "state": "starting",
       "sessionUrl": null,
       "auth": "ok",
       "loginUrl": null,
       "loginError": null,
       "inputs": [
        "y\r"
       ],
       "unlocks": []
      },
      {
       "after": "trust screen",
       "state": "starting",
       "sessionUrl": null,
       "auth": "ok",
       "loginUrl": null,
       "loginError": null,
       "inputs": [
        "y\r"
       ],
       "unlocks": [
        "trust"
       ]
      },
      {
       "after": "session url",
       "state": "connected",
       "sessionUrl": "https://claude.ai/code/session_TESTID_123",
       "auth": "ok",
       "loginUrl": null,
       "loginError": null,
       "inputs": [
        "y\r"
       ],
       "unlocks": [
        "trust"
       ]
      },
      {
       "after": "login required",
       "state": "connected",
       "sessionUrl": "https://claude.ai/code/session_TESTID_123",
       "auth": "login_required",
       "loginUrl": null,
       "loginError": null,
       "inputs": [
        "y\r"
       ],
       "unlocks": [
        "trust",
        "login"
       ]
      },
      {
       "after": "login url",
       "state": "connected",
       "sessionUrl": "https://claude.ai/code/session_TESTID_123",
       "auth": "login_required",
       "loginUrl": "https://claude.com/cai/oauth/authorize?code=true&client_id=FAKE-ID&response_type=code&state=FAKE_STATE",
       "loginError": null,
       "inputs": [
        "y\r"
       ],
       "unlocks": [
        "trust",
        "login"
       ]
      },
      {
       "after": "invalid code",
       "state": "connected",
       "sessionUrl": "https://claude.ai/code/session_TESTID_123",
       "auth": "login_required",
       "loginUrl": "https://claude.com/cai/oauth/authorize?code=true&client_id=FAKE-ID&response_type=code&state=FAKE_STATE",
       "loginError": "Invalid code",
       "inputs": [
        "y\r"
       ],
       "unlocks": [
        "trust",
        "login"
       ]
      },
      {
       "after": "save failed",
       "state": "connected",
       "sessionUrl": "https://claude.ai/code/session_TESTID_123",
       "auth": "keychain_locked",
       "loginUrl": "https://claude.com/cai/oauth/authorize?code=true&client_id=FAKE-ID&response_type=code&state=FAKE_STATE",
       "loginError": "Couldn't save your login",
       "inputs": [
        "y\r"
       ],
       "unlocks": [
        "trust",
        "login",
        "login"
       ]
      },
      {
       "after": "login successful",
       "state": "connected",
       "sessionUrl": "https://claude.ai/code/session_TESTID_123",
       "auth": "ok",
       "loginUrl": null,
       "loginError": null,
       "inputs": [
        "y\r"
       ],
       "unlocks": [
        "trust",
        "login",
        "login"
       ]
      }
     ]

supervisor trace (autoConsent=false)
  => [
      {
       "after": "consent prompt",
       "state": "starting",
       "sessionUrl": null,
       "auth": "ok",
       "loginUrl": null,
       "loginError": null,
       "inputs": [],
       "unlocks": []
      },
      {
       "after": "consent prompt again (only once)",
       "state": "starting",
       "sessionUrl": null,
       "auth": "ok",
       "loginUrl": null,
       "loginError": null,
       "inputs": [],
       "unlocks": []
      },
      {
       "after": "trust screen",
       "state": "starting",
       "sessionUrl": null,
       "auth": "ok",
       "loginUrl": null,
       "loginError": null,
       "inputs": [],
       "unlocks": [
        "trust"
       ]
      },
      {
       "after": "session url",
       "state": "connected",
       "sessionUrl": "https://claude.ai/code/session_TESTID_123",
       "auth": "ok",
       "loginUrl": null,
       "loginError": null,
       "inputs": [],
       "unlocks": [
        "trust"
       ]
      },
      {
       "after": "login required",
       "state": "connected",
       "sessionUrl": "https://claude.ai/code/session_TESTID_123",
       "auth": "login_required",
       "loginUrl": null,
       "loginError": null,
       "inputs": [],
       "unlocks": [
        "trust",
        "login"
       ]
      },
      {
       "after": "login url",
       "state": "connected",
       "sessionUrl": "https://claude.ai/code/session_TESTID_123",
       "auth": "login_required",
       "loginUrl": "https://claude.com/cai/oauth/authorize?code=true&client_id=FAKE-ID&response_type=code&state=FAKE_STATE",
       "loginError": null,
       "inputs": [],
       "unlocks": [
        "trust",
        "login"
       ]
      },
      {
       "after": "invalid code",
       "state": "connected",
       "sessionUrl": "https://claude.ai/code/session_TESTID_123",
       "auth": "login_required",
       "loginUrl": "https://claude.com/cai/oauth/authorize?code=true&client_id=FAKE-ID&response_type=code&state=FAKE_STATE",
       "loginError": "Invalid code",
       "inputs": [],
       "unlocks": [
        "trust",
        "login"
       ]
      },
      {
       "after": "save failed",
       "state": "connected",
       "sessionUrl": "https://claude.ai/code/session_TESTID_123",
       "auth": "keychain_locked",
       "loginUrl": "https://claude.com/cai/oauth/authorize?code=true&client_id=FAKE-ID&response_type=code&state=FAKE_STATE",
       "loginError": "Couldn't save your login",
       "inputs": [],
       "unlocks": [
        "trust",
        "login",
        "login"
       ]
      },
      {
       "after": "login successful",
       "state": "connected",
       "sessionUrl": "https://claude.ai/code/session_TESTID_123",
       "auth": "ok",
       "loginUrl": null,
       "loginError": null,
       "inputs": [],
       "unlocks": [
        "trust",
        "login",
        "login"
       ]
      }
     ]
