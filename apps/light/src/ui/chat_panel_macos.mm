#include "ui/chat_panel_macos.hpp"

#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>

#include <algorithm>
#include <string>
#include <utility>
#include <vector>

namespace {

NSString* text(const std::string& value) {
  NSString* result = [NSString stringWithUTF8String:value.c_str()];
  return result ?: @"";
}

std::string utf8(NSString* value) {
  const char* bytes = value ? value.UTF8String : nullptr;
  return bytes ? std::string(bytes) : std::string();
}

}  // namespace

// The action target. It holds the panel's state as an opaque pointer so the C++ header needs no Objective-C type.
@interface MonkyLightChatTarget : NSObject
- (instancetype)initWithOwner:(void*)owner;
@end

namespace monky::light::ui {

struct MacChatPanel::Impl {
  ChatController& chat;
  const Strings* strings;
  MonkyLightChatTarget* target = nil;
  NSView* content = nil;
  NSPopUpButton* channel = nil;
  NSButton* older = nil;
  NSTextView* transcript = nil;
  NSTextField* input = nil;
  NSButton* sendButton = nil;
  NSTextField* status = nil;
  std::vector<ChatLine> shown;
  bool keepTop = false;

  Impl(ChatController& controller, const Strings& value) : chat(controller), strings(&value) {}

  void build() {
    target = [[MonkyLightChatTarget alloc] initWithOwner:this];
    content = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 560, 320)];
    const CGFloat margin = 10;
    const CGFloat width = content.bounds.size.width;
    const CGFloat height = content.bounds.size.height;

    channel = [[NSPopUpButton alloc] initWithFrame:NSMakeRect(margin, height - margin - 26, width - 220, 26)
                                         pullsDown:NO];
    channel.autoresizingMask = NSViewWidthSizable | NSViewMinYMargin;
    channel.target = target;
    channel.action = @selector(channel:);
    channel.accessibilityLabel = text(strings->textChannel);
    [content addSubview:channel];

    older = [NSButton buttonWithTitle:text(strings->loadOlder) target:target action:@selector(older:)];
    older.frame = NSMakeRect(width - margin - 200, height - margin - 26, 200, 26);
    older.autoresizingMask = NSViewMinXMargin | NSViewMinYMargin;
    older.enabled = NO;  // Until the first page arrives.
    [content addSubview:older];

    NSScrollView* scroll = [NSTextView scrollableTextView];
    scroll.frame = NSMakeRect(margin, 70, width - 2 * margin, height - 70 - margin - 34);
    scroll.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    transcript = (NSTextView*)scroll.documentView;
    transcript.editable = NO;
    transcript.selectable = YES;
    transcript.font = [NSFont systemFontOfSize:NSFont.systemFontSize];
    [content addSubview:scroll];

    input = [NSTextField textFieldWithString:@""];
    input.frame = NSMakeRect(margin, 36, width - 2 * margin - 100, 24);
    input.autoresizingMask = NSViewWidthSizable | NSViewMaxYMargin;
    input.placeholderString = text(strings->messageField);
    input.accessibilityLabel = text(strings->messageField);
    input.target = target;
    input.action = @selector(send:);  // Return sends.
    [content addSubview:input];

    sendButton = [NSButton buttonWithTitle:text(strings->send) target:target action:@selector(send:)];
    sendButton.frame = NSMakeRect(width - margin - 92, 34, 92, 28);
    sendButton.autoresizingMask = NSViewMinXMargin | NSViewMaxYMargin;
    [content addSubview:sendButton];

    status = [NSTextField labelWithString:@""];
    status.frame = NSMakeRect(margin, 8, width - 2 * margin, 20);
    status.autoresizingMask = NSViewWidthSizable | NSViewMaxYMargin;
    [content addSubview:status];

    channels();
  }

  void focus() { [content.window makeFirstResponder:input]; }

  void channels() {
    const auto entries = chat.channels();
    const auto current = chat.channel();
    [channel removeAllItems];
    NSInteger selected = -1;
    for (const auto& entry : entries) {
      [channel addItemWithTitle:text(entry.name)];
      channel.lastItem.representedObject = text(entry.id);
      if (current && *current == entry.id) selected = channel.numberOfItems - 1;
    }
    if (entries.empty()) {
      status.stringValue = text(strings->noTextChannels);
      return;
    }
    // The first opening reads the first channel; a list refresh keeps the open one,
    // and a reconnection reads it again.
    const bool stale = chat.takeStale();
    if (selected < 0 || stale) {
      selected = std::max<NSInteger>(selected, 0);
      choose(selected);
    }
    [channel selectItemAtIndex:selected];
  }

  void choose(NSInteger index) {
    NSMenuItem* item = [channel itemAtIndex:index];
    if (!item) return;
    shown.clear();
    transcript.string = @"";
    status.stringValue = @"";
    keepTop = false;
    chat.open(utf8((NSString*)item.representedObject));
  }

  NSAttributedString* styled(const std::string& value) {
    // labelColor follows Dark Mode; a plain string would stay black.
    return [[NSAttributedString alloc] initWithString:text(value)
                                           attributes:@{
                                             NSFontAttributeName : [NSFont systemFontOfSize:NSFont.systemFontSize],
                                             NSForegroundColorAttributeName : NSColor.labelColor,
                                           }];
  }

  // Appends when the shown lines are still a prefix of the model's; anything
  // else (an older page, an edit) rewrites the transcript once.
  void render() {
    const auto lines = chat.lines();
    const bool prefix = lines.size() >= shown.size() &&
                        std::equal(shown.begin(), shown.end(), lines.begin(), [](const ChatLine& a, const ChatLine& b) {
                          return a.id == b.id && a.text == b.text;
                        });
    if (prefix && lines.size() == shown.size()) return;
    NSTextStorage* storage = transcript.textStorage;
    [storage beginEditing];
    if (!prefix) [storage setAttributedString:[[NSAttributedString alloc] initWithString:@""]];
    for (std::size_t index = prefix ? shown.size() : 0; index < lines.size(); ++index) {
      [storage appendAttributedString:styled((index > 0 ? "\n" : "") + lines[index].text)];
    }
    [storage endEditing];
    if (!prefix && keepTop) [transcript scrollRangeToVisible:NSMakeRange(0, 0)];
    else [transcript scrollRangeToVisible:NSMakeRange(transcript.string.length, 0)];
    keepTop = false;
    shown = lines;
  }

  void update(ChatChange change) {
    if (change == ChatChange::channels) channels();
    render();
    if (auto alert = chat.takeAlert()) status.stringValue = text(*alert);
    older.enabled = chat.canLoadOlder();
  }

  void relabel(const Strings& value) {
    strings = &value;
    channel.accessibilityLabel = text(strings->textChannel);
    older.title = text(strings->loadOlder);
    input.placeholderString = text(strings->messageField);
    input.accessibilityLabel = text(strings->messageField);
    sendButton.title = text(strings->send);
    status.stringValue = channel.numberOfItems == 0 ? text(strings->noTextChannels) : @"";
  }

  void send() {
    if (chat.send(utf8(input.stringValue))) {
      input.stringValue = @"";
      status.stringValue = @"";
    }
    focus();
  }

  void loadOlder() {
    keepTop = true;
    older.enabled = NO;
    chat.older();
  }
};

MacChatPanel::MacChatPanel(ChatController& chat, const Strings& text) : impl_(std::make_unique<Impl>(chat, text)) {
  @autoreleasepool {
    impl_->build();
  }
}

MacChatPanel::~MacChatPanel() {
  @autoreleasepool {
    impl_->chat.close();
    // Controls keep their target unretained.
    for (NSControl* control in @[ impl_->channel, impl_->older, impl_->input, impl_->sendButton ]) control.target = nil;
    [impl_->content removeFromSuperview];
  }
}

NSView* MacChatPanel::view() const { return impl_->content; }

void MacChatPanel::focus() {
  @autoreleasepool {
    impl_->focus();
  }
}

void MacChatPanel::update(ChatChange change) {
  @autoreleasepool {
    impl_->update(change);
  }
}

void MacChatPanel::relabel(const Strings& text) {
  @autoreleasepool {
    impl_->relabel(text);
  }
}

}  // namespace monky::light::ui

@implementation MonkyLightChatTarget {
  void* _owner;
}

- (instancetype)initWithOwner:(void*)owner {
  self = [super init];
  if (self) _owner = owner;
  return self;
}

- (monky::light::ui::MacChatPanel::Impl*)chat {
  return static_cast<monky::light::ui::MacChatPanel::Impl*>(_owner);
}

- (void)send:(id)sender {
  (void)sender;
  [self chat]->send();
}

- (void)older:(id)sender {
  (void)sender;
  [self chat]->loadOlder();
}

- (void)channel:(NSPopUpButton*)sender {
  [self chat]->choose(sender.indexOfSelectedItem);
}

@end
