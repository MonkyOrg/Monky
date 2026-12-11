// The platform first: the core finds WebCrypto and WebRTC where every runtime has them.
import './src/polyfills';
import { registerRootComponent } from 'expo';
import App from './src/App';

registerRootComponent(App);
