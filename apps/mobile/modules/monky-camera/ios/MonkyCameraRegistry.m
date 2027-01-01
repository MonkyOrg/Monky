#import "MonkyCameraRegistry.h"

#import <react-native-webrtc/ProcessorProvider.h>

@implementation MonkyCameraRegistry

+ (void)addProcessor:(id)processor forName:(NSString *)name {
    [ProcessorProvider addProcessor:processor forName:name];
}

@end
