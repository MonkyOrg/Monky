#include "ui/settings_window_macos.hpp"

#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>

#include <algorithm>
#include <cstdint>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace {

constexpr std::uint16_t kEscape = 0x35;

NSString* text(const std::string& value) {
  NSString* result = [NSString stringWithUTF8String:value.c_str()];
  return result ?: @"";
}

}  // namespace

// The window delegate and action target. It holds the window's state as an
// opaque pointer so the C++ header needs no Objective-C type.
@interface MonkyLightSettingsTarget : NSObject <NSWindowDelegate>
- (instancetype)initWithOwner:(void*)owner;
@end

namespace monky::light::ui {

struct MacSettingsWindow::Impl {
  struct List {
    NSTextField* label = nil;
    NSPopUpButton* control = nil;
    std::vector<MenuEntry> rows;
  };

  TrayController& controller;
  std::function<void()> onChanged;
  std::function<void()> onClosed;
  const Strings* strings = nullptr;
  MonkyLightSettingsTarget* target = nil;
  NSWindow* window = nil;
  List languages;
  List inputs;
  List outputs;
  NSTextField* pushToTalkLabel = nil;
  NSSwitch* pushToTalk = nil;
  NSTextField* key = nil;
  NSButton* changeKey = nil;
  NSButton* removeKey = nil;
  NSTextField* hint = nil;
  NSTextField* startupLabel = nil;
  NSSwitch* startup = nil;
  NSTextField* startupNote = nil;
  // Present only while a key is being chosen.
  id monitor = nil;
  bool closed = false;

  Impl(TrayController& value, std::function<void()> changedCallback, std::function<void()> closedCallback)
      : controller(value), onChanged(std::move(changedCallback)), onClosed(std::move(closedCallback)) {}

  void build() {
    constexpr CGFloat width = 440;
    constexpr CGFloat height = 400;
    constexpr CGFloat margin = 16;
    constexpr CGFloat inner = width - 2 * margin;
    target = [[MonkyLightSettingsTarget alloc] initWithOwner:this];
    window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, width, height)
                                         styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                                                   NSWindowStyleMaskMiniaturizable
                                           backing:NSBackingStoreBuffered
                                             defer:NO];
    window.releasedWhenClosed = NO;
    window.delegate = target;
    NSView* content = window.contentView;
    // Laid out from the top; AppKit counts from the bottom.
    CGFloat y = height - margin;
    const auto label = [&](CGFloat labelWidth, CGFloat labelHeight, bool wraps) {
      NSTextField* field = wraps ? [NSTextField wrappingLabelWithString:@""] : [NSTextField labelWithString:@""];
      field.frame = NSMakeRect(margin, y - labelHeight, labelWidth, labelHeight);
      [content addSubview:field];
      return field;
    };
    const auto list = [&](List& result, SEL action) {
      result.label = label(inner, 18, false);
      result.control = [[NSPopUpButton alloc] initWithFrame:NSMakeRect(margin, y - 46, inner, 26) pullsDown:NO];
      result.control.target = target;
      result.control.action = action;
      [content addSubview:result.control];
      y -= 58;
    };
    const auto toggle = [&](NSTextField* __strong& caption, SEL action) {
      caption = label(inner - 60, 18, false);
      NSSwitch* control = [[NSSwitch alloc] initWithFrame:NSMakeRect(width - margin - 42, y - 21, 42, 24)];
      control.target = target;
      control.action = action;
      [content addSubview:control];
      y -= 32;
      return control;
    };
    list(languages, @selector(language:));
    list(inputs, @selector(input:));
    list(outputs, @selector(output:));
    pushToTalk = toggle(pushToTalkLabel, @selector(pushToTalk:));
    key = label(inner, 18, false);
    key.lineBreakMode = NSLineBreakByTruncatingTail;
    y -= 24;
    changeKey = [NSButton buttonWithTitle:@"" target:target action:@selector(changeKey:)];
    changeKey.frame = NSMakeRect(margin - 4, y - 28, 150, 28);
    [content addSubview:changeKey];
    removeKey = [NSButton buttonWithTitle:@"" target:target action:@selector(removeKey:)];
    removeKey.frame = NSMakeRect(margin + 150, y - 28, 150, 28);
    [content addSubview:removeKey];
    y -= 32;
    hint = label(inner, 34, true);
    y -= 40;
    startup = toggle(startupLabel, @selector(startup:));
    startupNote = label(inner, 34, true);
    startupNote.textColor = NSColor.secondaryLabelColor;

    update(controller.presentation());
    [window center];
    focus();
  }

  void focus() {
    // An accessory application is not active on its own.
    [NSApp activateIgnoringOtherApps:YES];
    [window makeKeyAndOrderFront:nil];
  }

  void relabel() {
    window.title = text(strings->settingsTitle);
    const auto name = [](NSTextField* caption, NSView* control, const char* value) {
      caption.stringValue = text(value);
      control.accessibilityLabel = text(value);
    };
    name(languages.label, languages.control, strings->language);
    name(inputs.label, inputs.control, strings->input);
    name(outputs.label, outputs.control, strings->output);
    name(pushToTalkLabel, pushToTalk, strings->pushToTalk);
    name(startupLabel, startup, strings->startWithSystem);
    removeKey.title = text(strings->removeKey);
    stopCapture();
  }

  static void fill(List& list, const std::vector<MenuEntry>& rows) {
    const bool same = std::equal(rows.begin(), rows.end(), list.rows.begin(), list.rows.end(),
                                 [](const MenuEntry& a, const MenuEntry& b) { return a.id == b.id && a.name == b.name; });
    if (!same) {
      [list.control removeAllItems];
      for (const auto& row : rows) {
        // addItemWithTitle: would drop an earlier device of the same name.
        [list.control.menu addItem:[[NSMenuItem alloc] initWithTitle:text(row.name) action:nil keyEquivalent:@""]];
      }
    }
    list.rows = rows;
    const auto selected = std::find_if(rows.begin(), rows.end(), [](const MenuEntry& row) { return row.selected; });
    [list.control selectItemAtIndex:selected == rows.end() ? -1 : static_cast<NSInteger>(selected - rows.begin())];
  }

  static std::optional<std::string> chosen(const List& list) {
    const auto index = list.control.indexOfSelectedItem;
    if (index < 0 || static_cast<std::size_t>(index) >= list.rows.size()) return std::nullopt;
    return list.rows[static_cast<std::size_t>(index)].id;
  }

  void update(const Presentation& view) {
    if (strings != view.text) {
      strings = view.text;
      relabel();
    }
    fill(languages, view.languages);
    fill(inputs, view.inputs);
    fill(outputs, view.outputs);
    pushToTalk.state = view.pushToTalkChecked ? NSControlStateValueOn : NSControlStateValueOff;
    startup.state = view.startupChecked ? NSControlStateValueOn : NSControlStateValueOff;
    startup.enabled = view.startupAvailable;
    // Never hidden: a switch that cannot be used here says why.
    startupNote.stringValue = view.startupAvailable ? @"" : text(strings->startupUnavailable);
    key.stringValue = text(std::string(strings->pushToTalkKey) + ": " + view.pushToTalkKeyName);
    removeKey.enabled = view.hasPushToTalkKey;
  }

  // A local monitor sees only this application's input, so choosing a key needs
  // no Accessibility permission.
  void startCapture() {
    if (monitor) return;
    changeKey.title = text(strings->cancel);
    hint.stringValue = text(strings->pressKey);
    Impl* self = this;
    monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown | NSEventMaskFlagsChanged |
                                                            NSEventMaskOtherMouseDown
                                                    handler:^NSEvent*(NSEvent* event) {
                                                      return self->capture(event) ? nil : event;
                                                    }];
  }

  void stopCapture() {
    if (monitor) [NSEvent removeMonitor:monitor];
    monitor = nil;
    changeKey.title = text(strings->changeKey);
    hint.stringValue = @"";
  }

  // Returns true when the event belonged to the choice and goes no further.
  bool capture(NSEvent* event) {
    if (event.window != window) return false;
    if (event.type == NSEventTypeOtherMouseDown) {
      choose(PushToTalkKey::Kind::mouse, static_cast<std::uint16_t>(event.buttonNumber));
      return true;
    }
    const auto code = static_cast<std::uint16_t>(event.keyCode);
    if (event.type == NSEventTypeFlagsChanged) {
      // Only a right-hand modifier going down is a choice; the others are ignored.
      const auto mask = macRightModifierMask(code);
      if (mask && (event.modifierFlags & *mask) != 0) choose(PushToTalkKey::Kind::keyboard, code);
      return true;
    }
    if (event.isARepeat) return true;
    if (code == kEscape) stopCapture();
    else choose(PushToTalkKey::Kind::keyboard, code);
    return true;
  }

  void choose(PushToTalkKey::Kind kind, std::uint16_t code) {
    const auto found = pushToTalkKeyFromCode(kind, KeyPlatform::mac, code);
    if (!found) {
      hint.stringValue = text(strings->keyRefused);
      return;
    }
    stopCapture();
    controller.setPushToTalkKey(found->name);
  }

  void closedByUser() {
    if (closed) return;
    closed = true;
    stopCapture();
    window.delegate = nil;
    // Released by the tray after this callback returns.
    if (onClosed) onClosed();
  }
};

MacSettingsWindow::MacSettingsWindow(TrayController& controller, std::function<void()> changed,
                                     std::function<void()> closed)
    : impl_(std::make_unique<Impl>(controller, std::move(changed), std::move(closed))) {
  @autoreleasepool {
    impl_->build();
  }
}

MacSettingsWindow::~MacSettingsWindow() {
  @autoreleasepool {
    impl_->stopCapture();
    impl_->window.delegate = nil;
    [impl_->window orderOut:nil];
  }
}

bool MacSettingsWindow::closed() const { return impl_->closed; }

void MacSettingsWindow::focus() {
  @autoreleasepool {
    impl_->focus();
  }
}

void MacSettingsWindow::update(const Presentation& view) {
  @autoreleasepool {
    impl_->update(view);
  }
}

void MacSettingsWindow::notice(const std::string& detail) {
  @autoreleasepool {
    // The instructions for choosing a key matter more while one is awaited.
    if (!impl_->monitor) impl_->hint.stringValue = text(detail);
  }
}

}  // namespace monky::light::ui

@implementation MonkyLightSettingsTarget {
  void* _owner;
}

- (instancetype)initWithOwner:(void*)owner {
  self = [super init];
  if (self) _owner = owner;
  return self;
}

- (monky::light::ui::MacSettingsWindow::Impl*)panel {
  return static_cast<monky::light::ui::MacSettingsWindow::Impl*>(_owner);
}

- (void)language:(id)sender {
  (void)sender;
  auto* panel = [self panel];
  if (const auto id = panel->chosen(panel->languages)) panel->controller.setLanguage(*id);
}

- (void)input:(id)sender {
  (void)sender;
  auto* panel = [self panel];
  if (const auto id = panel->chosen(panel->inputs)) panel->controller.selectInput(*id);
}

- (void)output:(id)sender {
  (void)sender;
  auto* panel = [self panel];
  if (const auto id = panel->chosen(panel->outputs)) panel->controller.selectOutput(*id);
}

- (void)pushToTalk:(NSSwitch*)sender {
  [self panel]->controller.setPushToTalk(sender.state == NSControlStateValueOn);
}

- (void)changeKey:(id)sender {
  (void)sender;
  auto* panel = [self panel];
  if (panel->monitor) panel->stopCapture();
  else panel->startCapture();
}

- (void)removeKey:(id)sender {
  (void)sender;
  auto* panel = [self panel];
  panel->stopCapture();
  panel->controller.setPushToTalkKey(std::nullopt);
}

- (void)startup:(NSSwitch*)sender {
  auto* panel = [self panel];
  panel->controller.setStartup(sender.state == NSControlStateValueOn);
  panel->onChanged();  // The system answers at once; a refusal arrives as an alert.
}

- (void)windowDidResignKey:(NSNotification*)notification {
  (void)notification;
  // Keys go elsewhere now, so the choice would never end.
  [self panel]->stopCapture();
}

- (void)windowWillClose:(NSNotification*)notification {
  (void)notification;
  [self panel]->closedByUser();
}

@end
