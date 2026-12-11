# Device accessibility and connectivity support matrix

This document distinguishes browser capabilities from verified hardware support. A browser API being present is not proof that a particular peripheral works.

## Current ·55 browser bridge

| Capability | Current implementation | What is not claimed |
|---|---|---|
| Semantic text output | A polite live region exposes the composed message to assistive technology | It does not prove that a Braille display is paired or rendering correctly |
| Physical Braille | Can work through the operating system's screen reader when that OS, screen reader and display already support one another | No native Braille driver or direct WebHID device protocol is implemented |
| Speech output | Uses Web Speech synthesis when exposed by the browser | Voice availability and quality vary by OS/browser; no offline voice guarantee |
| Speech input | Uses browser SpeechRecognition when exposed | Recognition may use a remote service; no offline/privacy guarantee |
| AAC | Built-in phrases, local custom phrases, categories and editable output | Local browser storage is not a synced profile or backup |
| AAC sequences | Build an ordered sequence from phrases and put it into the editable message | No pictogram library or cross-device AAC profile sync yet |
| Haptics | Calls navigator.vibrate when exposed | Desktop support and physical actuator behavior are not guaranteed |
| Peer messaging | WebRTC DataChannel with DTLS and manual out-of-band fingerprint comparison | No automatic identity directory, signaling service, delivery receipt or guaranteed NAT traversal |
| TURN | Accepts deployment-injected TURN URLs and credentials | No TURN service is provisioned by this repository |

## Braille integration strategy

The web app should first integrate with the platform accessibility tree. The output remains ordinary Unicode text in a correctly labelled live region; the OS screen reader is responsible for sending it to a paired Braille display.

Direct device control is a separate native integration. There is no universal browser API or universal Braille display wire protocol. A production adapter must be selected and tested against specific device families and operating systems. Candidate native integration points include:

- Windows: screen-reader interoperability (NVDA/JAWS) and their documented extension APIs.
- Apple platforms: VoiceOver and the platform accessibility APIs.
- Android: TalkBack and Android accessibility services.

Do not add a generic WebHID implementation until a concrete device protocol, permission model, browser support matrix and test hardware are identified. Do not claim physical Braille support from a simulated HID device or a browser mock.

## Hardware acceptance test

For each supported model and OS combination, record:

1. Exact display model, firmware, host OS, browser and screen-reader versions.
2. Pairing and reconnection behavior.
3. Unicode text, punctuation, line wrapping and cursor/navigation behavior.
4. Live-region updates without duplicate or lost announcements.
5. Input from display routing keys where supported.
6. Behavior after sleep, USB/Bluetooth disconnect and browser reload.
7. User confirmation on the physical display, not only a DOM assertion.

## AAC next steps

The current phrase sequence is an in-memory draft. Custom phrases persist only in the current browser's local storage. Before calling this a personal profile feature, implement named profiles, export/import, explicit deletion, schema versioning and migration tests. Synchronization must be opt-in and must not silently upload sensitive communication.

## P2P recovery and TURN

The current pilot uses manual SDP exchange. TURN credentials are supplied at deployment time through `window.SNG_TURN_CONFIG`; never commit credentials to this repository. A failed/disconnected connection can generate a bounded ICE-restart offer, but a person must still transfer the updated SDP and apply the answer. Fully automatic recovery requires a signaling service, authenticated session binding, expiry, abuse controls and a deployment-managed TURN service.

## Verification status

Automated browser tests can verify DOM semantics, keyboard operation, local AAC persistence, WebRTC negotiation between isolated browser pages and the fingerprint gate. They cannot verify a physical Braille display, real microphone acoustics, speaker audibility, vibration motor strength, carrier-network changes or a production TURN relay. Those require physical device and deployment tests.
