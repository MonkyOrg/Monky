import { install } from 'react-native-quick-crypto';
import { registerGlobals } from 'react-native-webrtc';

// WebCrypto (Ed25519, PBKDF2, AES-GCM) from native code: identity, backups and DMs.
install();
// RTCPeerConnection, MediaStream and getUserMedia, as browsers name them: the core's calls and mediasoup use them.
registerGlobals();
