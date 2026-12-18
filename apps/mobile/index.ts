// The platform first: the core finds WebCrypto and WebRTC where every runtime has them.
import './src/polyfills';
import './src/app/startupContrast';
import { registerRootComponent } from 'expo';
import { AppRegistry } from 'react-native';
import App from './src/App';
import { callKeepAliveTask } from './src/app/call/keepAlive';
import { startAppLog } from './src/platform/log';

startAppLog();
registerRootComponent(App);
// Started by the native call module: keeps the timers running while a call goes on in the background.
AppRegistry.registerHeadlessTask('MonkyCallKeepAlive', () => callKeepAliveTask);
