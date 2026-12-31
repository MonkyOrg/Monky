#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/**
 * Gives react-native-webrtc a frame processor written in Swift. Its headers are not a module Swift can import,
 * so they are only seen from the implementation.
 */
@interface MonkyCameraRegistry : NSObject

/** `processor` answers `capturer:didCaptureVideoFrame:` with the frame to send. */
+ (void)addProcessor:(id)processor forName:(NSString *)name;

@end

NS_ASSUME_NONNULL_END
