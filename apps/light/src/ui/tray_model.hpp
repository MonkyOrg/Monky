#pragma once

#include "push_to_talk_key.hpp"
#include "ui/tray_strings.hpp"

#include <json.hpp>

#include <algorithm>
#include <array>
#include <cstddef>
#include <set>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace monky::light::ui {

using Json = nlohmann::json;

// One selectable row of the interface: a voice channel or an audio device.
struct MenuEntry {
  // Empty for the operating system default audio device.
  std::string id;
  std::string name;
  bool selected = false;
};

// Someone else in the current call, with the volume this profile hears them at.
struct Person {
  std::string sessionId;
  std::string name;
  int volume = 100;
  bool speaking = false;
  bool muted = false;
  bool deafened = false;
};

// Someone in a voice channel, whether or not the local user is there too.
struct Occupant {
  std::string channelId;
  Person person;
  bool self = false;
  // In the local user's call, where a volume applies.
  bool heard = false;
};

// How a list or a menu names someone in the call.
inline std::string personLabel(const Person& person, const Strings& text) {
  auto result = person.name;
  if (person.volume != 100) result += " · " + std::to_string(person.volume) + "%";
  const auto* state = person.speaking ? text.speaking : person.deafened ? text.deafened
                                                    : person.muted    ? text.muted
                                                                      : nullptr;
  if (state) result += " (" + std::string(state) + ")";
  return result;
}

// The volumes a native menu offers.
inline constexpr std::array<int, 7> kVolumePresets{0, 25, 50, 75, 100, 150, 200};

// Everything the native interface draws, already localized. Platform code only
// maps these fields onto menu items, so this is the one place where interface
// behaviour is decided and the only part worth covering with unit tests.
struct Presentation {
  // The strings everything below was written with.
  const Strings* text = &kEnglish;
  std::string tooltip;
  std::string status;
  std::string serverName;
  // Icon variants. They are independent: a disconnected client can be muted.
  bool connected = false;
  bool inCall = false;
  bool silenced = false;
  std::vector<MenuEntry> channels;
  std::vector<MenuEntry> inputs;
  std::vector<MenuEntry> outputs;
  bool canJoin = false;
  bool canLeave = false;
  bool muteChecked = false;
  bool muteEnabled = false;
  bool deafenChecked = false;
  bool deafenEnabled = false;
  std::string muteLabel;
  std::string deafenLabel;
  // The local user is speaking in an established call.
  bool speaking = false;
  bool pushToTalkChecked = false;
  std::string pushToTalkLabel;
  // The chosen key for the settings panel, which has room to say only its name.
  std::string pushToTalkKeyName;
  bool hasPushToTalkKey = false;
  // The system language first, then each language in its own name.
  std::vector<MenuEntry> languages;
  // The key the interface must watch, only while push-to-talk can transmit: a
  // global hook costs nothing when it is not installed.
  std::optional<PushToTalkKey> hotkey;
  std::vector<Person> people;
  // By name; empty while disconnected, when nobody knows who is where.
  std::vector<Occupant> occupants;
  // Only when opened as an application, where the window can ask again.
  bool canSwitchServer = false;
  // Same condition, minus development and QA profiles: see systemStartup().
  bool startupAvailable = false;
  bool startupChecked = false;
  // A newer Light to download, and how the interface offers it; empty when there is none.
  std::string updateVersion;
  std::string updateLabel;
};

// One row of the main window's tree: the server, its voice channels and, inside
// each, the people there. The depth of a row is its kind.
struct TreeRow {
  enum class Kind { server, channel, person };
  // What the icon says. The label says it too, for who cannot see the icon.
  enum class Mark { server, channel, currentChannel, idle, speaking, muted, deafened };
  Kind kind = Kind::server;
  // The channel or session; empty for the server.
  std::string id;
  std::string label;
  Mark mark = Mark::server;
  // The local user's channel, which reads as the current one.
  bool current = false;
  // Someone else in the local user's call, whose volume can change.
  bool heard = false;
  bool self = false;
  int volume = 100;

  bool sameItem(const TreeRow& other) const { return kind == other.kind && id == other.id; }
};

inline std::vector<TreeRow> serverTree(const Presentation& view) {
  std::vector<TreeRow> result;
  TreeRow server;
  server.label = view.serverName.empty() ? std::string(view.text->application) : view.serverName;
  result.push_back(std::move(server));
  for (const auto& channel : view.channels) {
    TreeRow row;
    row.kind = TreeRow::Kind::channel;
    row.id = channel.id;
    row.label = channel.name;
    row.current = channel.selected;
    if (channel.selected && view.connected && !view.inCall) row.label += " · " + std::string(view.text->joining);
    row.mark = channel.selected ? TreeRow::Mark::currentChannel : TreeRow::Mark::channel;
    result.push_back(std::move(row));
    for (const auto& occupant : view.occupants) {
      if (occupant.channelId != channel.id) continue;
      const auto& person = occupant.person;
      TreeRow entry;
      entry.kind = TreeRow::Kind::person;
      entry.id = person.sessionId;
      entry.label = personLabel(person, *view.text);
      entry.mark = person.speaking ? TreeRow::Mark::speaking : person.deafened ? TreeRow::Mark::deafened
                                                           : person.muted    ? TreeRow::Mark::muted
                                                                             : TreeRow::Mark::idle;
      entry.heard = occupant.heard;
      entry.self = occupant.self;
      entry.volume = person.volume;
      result.push_back(std::move(entry));
    }
  }
  return result;
}

// The row to select after the tree changed: the one the user chose while it
// exists, else the channel of the call, else the first channel.
inline std::size_t treeSelection(const std::vector<TreeRow>& rows, const std::optional<TreeRow>& chosen) {
  const auto find = [&](auto matches) {
    return static_cast<std::size_t>(std::find_if(rows.begin(), rows.end(), matches) - rows.begin());
  };
  auto result = rows.size();
  // The server is the only row before the sign-in, so it is never a choice.
  if (chosen && chosen->kind != TreeRow::Kind::server) result = find([&](const TreeRow& row) { return row.sameItem(*chosen); });
  if (result == rows.size()) result = find([](const TreeRow& row) { return row.current; });
  if (result == rows.size()) result = find([](const TreeRow& row) { return row.kind == TreeRow::Kind::channel; });
  return result == rows.size() ? 0 : result;
}

// Rebuilds the interface state from the events the console consumer already
// receives, so the tray never needs a second query path into the core.
class TrayModel final {
 public:
  explicit TrayModel(Language language = Language::english) : system_(language), text_(&textFor(language)) {}

  // Returns true when the interface must react: redraw, or show a pending alert.
  // Events that only carry statistics deliberately return false so a call does
  // not wake the interface thread on every measurement.
  bool apply(const Json& event) {
    if (!event.is_object()) return false;
    const auto name = stringAt(event, "event");
    if (name == "connecting") return relink(Link::connecting);
    if (name == "authenticating") return relink(Link::authenticating);
    if (name == "authenticated") {
      serverName_ = stringAt(event, "serverName");
      selfSession_ = stringAt(event, "sessionId");
      applyInput(event);
      applyChannels(event);
      applyOccupants(event);
      // The list is only enumerated on demand; ask once the session is usable.
      refreshDevices_ = true;
      relink(Link::ready);
      return true;
    }
    if (name == "state") return applyState(event);
    if (name == "settings") {
      language_ = idAt(event, "language");
      text_ = &textFor(languageFor(language_.value_or(""), system_));
      applyInput(event);
      inputPreference_ = idAt(event, "inputDeviceId");
      outputPreference_ = idAt(event, "outputDeviceId");
      return true;
    }
    if (name == "input-mode") {
      pushToTalk_ = stringAt(event, "mode") == "push_to_talk";
      return true;
    }
    if (name == "push-to-talk-key") {
      pushToTalkKey_ = idAt(event, "key");
      return true;
    }
    if (name == "participants") {
      applyMembers(event);
      return true;
    }
    if (name == "participant-volume") {
      const auto session = stringAt(event, "sessionId");
      const auto volume = event.find("volume");
      for (auto& person : members_) {
        if (person.sessionId == session && volume != event.end() && volume->is_number_integer()) {
          person.volume = volume->get<int>();
        }
      }
      // Only the menu shows volumes, and it is rebuilt when it opens.
      return false;
    }
    if (name == "speaking") {
      const auto session = stringAt(event, "sessionId");
      if (boolAt(event, "speaking")) speakers_.insert(session);
      else speakers_.erase(session);
      // Only the local user's speech changes the icon; the menu reads the rest when it opens.
      return session == selfSession_;
    }
    if (name == "voice-occupancy") {
      applyOccupants(event);
      return false;
    }
    if (name == "channels-changed") {
      applyChannels(event);
      return true;
    }
    if (name == "disconnected") {
      mediaConnected_ = false;
      return relink(boolAt(event, "reconnecting") ? Link::reconnecting : Link::disconnected);
    }
    if (name == "stopped") {
      mediaConnected_ = false;
      channelId_.reset();
      members_.clear();
      speakers_.clear();
      return relink(Link::disconnected);
    }
    if (name == "voice-admitted") {
      channelId_ = idAt(event, "channelId");
      return true;
    }
    if (name == "voice-left") {
      channelId_.reset();
      mediaConnected_ = false;
      members_.clear();
      speakers_.clear();
      return true;
    }
    if (name == "voice-policy") return applyPolicy(event);
    if (name == "media-connected") {
      mediaConnected_ = true;
      return true;
    }
    if (name == "media-reconnecting") {
      mediaConnected_ = false;
      return true;
    }
    if (name == "audio-devices") {
      inputs_ = entries(event, "inputs");
      outputs_ = entries(event, "outputs");
      inputPreference_ = idAt(event, "inputDeviceId");
      outputPreference_ = idAt(event, "outputDeviceId");
      return true;
    }
    if (name == "audio-devices-changed") {
      // The answer replaces the list; enumerating here would open the devices twice.
      refreshDevices_ = true;
      return false;
    }
    if (name == "audio-device-selected") return applySelection(event);
    if (name == "microphone-permission") return applyMicrophone(event);
    if (name == "kicked") {
      alert_ = text_->kicked;
      return true;
    }
    if (name == "media-error" || name == "media-cleanup-error") {
      // A failure tied to one participant costs only that participant's audio.
      if (stringAt(event, "sessionId").empty()) mediaConnected_ = false;
      alert_ = detail(event);
      return true;
    }
    // The chat window explains its own refusals in place.
    if (name == "command-error" && stringAt(event, "id").starts_with("chat-")) return false;
    if (name == "session-error" || name == "fatal-error" || name == "transport-error" ||
        name == "command-error") {
      alert_ = serverKeyAlert(event).value_or(detail(event));
      return true;
    }
    return false;
  }

  // Events that change only how people are listed. apply() leaves them out because
  // a closed menu shows nothing; an open main window does.
  static bool changesTree(const Json& event) {
    if (!event.is_object()) return false;
    const auto name = stringAt(event, "event");
    return name == "speaking" || name == "participant-volume" || name == "voice-occupancy";
  }

  // True when it was not known yet, so each version is announced once.
  bool offerUpdate(const std::string& version) {
    if (std::exchange(updateVersion_, version) == version) return false;
    updateNotice_ = true;
    return true;
  }

  std::optional<std::string> takeUpdateNotice() {
    if (!std::exchange(updateNotice_, false)) return std::nullopt;
    return std::string(text_->newVersion) + " " + updateVersion_ + ".";
  }

  Presentation presentation() const {
    Presentation result;
    result.text = text_;
    result.updateVersion = updateVersion_;
    if (!updateVersion_.empty()) result.updateLabel = std::string(text_->downloadVersion) + " " + updateVersion_;
    result.serverName = serverName_;
    result.languages = {{{}, text_->systemDefault, !language_},
                        {"pt-BR", "Português (Brasil)", language_ == "pt-BR"},
                        {"en", "English", language_ == "en"}};
    result.status = status();
    result.tooltip = serverName_.empty() ? std::string(text_->application) + " — " + result.status
                                         : std::string(text_->application) + " · " + serverName_ +
                                               " — " + result.status;
    result.connected = link_ == Link::ready;
    result.inCall = channelId_.has_value() && mediaConnected_;
    result.silenced = muted_ || serverMuted_ || permissionMuted_ || deafened_ || serverDeafened_;
    result.channels = channels_;
    for (auto& channel : result.channels) channel.selected = channelId_ && *channelId_ == channel.id;
    result.inputs = select(inputs_, inputPreference_, unavailableInput_);
    result.outputs = select(outputs_, outputPreference_, unavailableOutput_);
    result.canJoin = link_ == Link::ready;
    result.canLeave = channelId_.has_value();
    result.muteChecked = muted_ || serverMuted_ || permissionMuted_;
    result.muteEnabled = !serverMuted_ && !permissionMuted_;
    result.deafenChecked = deafened_ || serverDeafened_;
    result.deafenEnabled = !serverDeafened_;
    // Who keeps the microphone closed: a moderator, or the room's Speak permission.
    result.muteLabel = label(text_->muteMicrophone, serverMuted_       ? text_->byServer
                                                   : permissionMuted_ ? text_->noPermissionToSpeak
                                                                      : nullptr);
    result.deafenLabel = label(text_->deafen, serverDeafened_ ? text_->byServer : nullptr);
    result.speaking = result.inCall && speakers_.contains(selfSession_);
    result.pushToTalkChecked = pushToTalk_;
    const auto key = pushToTalkKey_ ? parsePushToTalkKey(*pushToTalkKey_) : std::nullopt;
    const bool usable = key && hotkeyUsable(*key);
    result.pushToTalkLabel = label(text_->pushToTalk, nullptr);
    if (!key) result.pushToTalkLabel += " (" + std::string(text_->noPushToTalkKey) + ")";
    else {
      result.pushToTalkLabel += " (" + std::string(text_->key) + ": " + key->name;
      if (!usable) result.pushToTalkLabel += ", " + std::string(text_->keyUnavailable);
      result.pushToTalkLabel += ")";
    }
    result.hasPushToTalkKey = key.has_value();
    result.pushToTalkKeyName = key ? key->name : std::string(text_->noKeyChosen);
    if (key && !usable) result.pushToTalkKeyName += " (" + std::string(text_->keyUnavailable) + ")";
    if (pushToTalk_ && usable && channelId_) result.hotkey = key;
    for (const auto& member : members_) {
      if (member.sessionId == selfSession_) continue;
      auto person = member;
      person.speaking = speakers_.contains(member.sessionId);
      if (person.name.empty()) person.name = text_->participant;
      result.people.push_back(std::move(person));
    }
    if (!result.connected) return result;
    result.occupants = occupants_;
    for (auto& occupant : result.occupants) {
      auto& person = occupant.person;
      occupant.self = person.sessionId == selfSession_;
      if (occupant.self) {
        person.name = person.name.empty() ? std::string(text_->you) : person.name + " (" + text_->you + ")";
        if (channelId_ != occupant.channelId) continue;
        // The own state is known here before the server repeats it.
        person.speaking = result.speaking;
        person.muted = result.muteChecked;
        person.deafened = result.deafenChecked;
        continue;
      }
      if (person.name.empty()) person.name = text_->participant;
      const auto member = std::find_if(members_.begin(), members_.end(), [&](const Person& value) {
        return value.sessionId == person.sessionId;
      });
      if (member == members_.end()) continue;
      occupant.heard = true;
      person.volume = member->volume;
      person.speaking = speakers_.contains(person.sessionId);
    }
    return result;
  }

  // An alert is consumed once shown so a notification is never repeated.
  std::optional<std::string> takeAlert() { return std::exchange(alert_, std::nullopt); }

  // True once when the device list must be enumerated again.
  bool takeDeviceRefresh() { return std::exchange(refreshDevices_, false); }

 private:
  enum class Link { connecting, authenticating, ready, reconnecting, disconnected };

  // macOS reports no key code for some names a Windows profile may hold.
  static bool hotkeyUsable(const PushToTalkKey& key) {
#ifdef __APPLE__
    return key.mac.has_value();
#else
    return key.windows != 0;
#endif
  }

  void applyInput(const Json& event) {
    if (event.contains("inputMode")) pushToTalk_ = stringAt(event, "inputMode") == "push_to_talk";
    if (event.contains("pushToTalkKey")) pushToTalkKey_ = idAt(event, "pushToTalkKey");
  }

  void applyMembers(const Json& event) {
    const auto found = event.find("members");
    if (found == event.end() || !found->is_array()) return;
    members_.clear();
    std::set<std::string> present;
    for (const auto& value : *found) {
      if (!value.is_object()) continue;
      Person person;
      person.sessionId = stringAt(value, "sessionId");
      if (person.sessionId.empty()) continue;
      person.name = stringAt(value, "name");
      const auto volume = value.find("volume");
      if (volume != value.end() && volume->is_number_integer()) person.volume = volume->get<int>();
      present.insert(person.sessionId);
      members_.push_back(std::move(person));
    }
    // Someone who left cannot still be speaking.
    std::erase_if(speakers_, [&](const std::string& session) { return !present.contains(session); });
  }

  void applyOccupants(const Json& event) {
    const auto found = event.find("occupants");
    if (found == event.end() || !found->is_array()) return;
    occupants_.clear();
    for (const auto& value : *found) {
      if (!value.is_object()) continue;
      Occupant occupant;
      occupant.channelId = stringAt(value, "channelId");
      occupant.person.sessionId = stringAt(value, "sessionId");
      occupant.person.name = stringAt(value, "name");
      occupant.person.muted = boolAt(value, "muted");
      occupant.person.deafened = boolAt(value, "deafened");
      if (!occupant.channelId.empty() && !occupant.person.sessionId.empty()) occupants_.push_back(std::move(occupant));
    }
    std::stable_sort(occupants_.begin(), occupants_.end(), [](const Occupant& left, const Occupant& right) {
      return left.person.name < right.person.name;
    });
  }

  static std::string stringAt(const Json& value, const char* key) {
    const auto found = value.find(key);
    return found != value.end() && found->is_string() ? found->get<std::string>() : std::string();
  }

  static bool boolAt(const Json& value, const char* key) {
    const auto found = value.find(key);
    return found != value.end() && found->is_boolean() && found->get<bool>();
  }

  static std::optional<std::string> idAt(const Json& value, const char* key) {
    const auto found = value.find(key);
    if (found == value.end() || !found->is_string() || found->get<std::string>().empty()) {
      return std::nullopt;
    }
    return found->get<std::string>();
  }

  static const Json* objectAt(const Json& value, const char* key) {
    const auto found = value.find(key);
    return found != value.end() && found->is_object() ? &*found : nullptr;
  }

  std::string detail(const Json& event) const {
    auto result = stringAt(event, "detail");
    return result.empty() ? std::string(text_->disconnected) : result;
  }

  // A sign-in the core refused over the server's identity key, explained in the interface language (#821).
  std::optional<std::string> serverKeyAlert(const Json& event) const {
    const auto code = stringAt(event, "code");
    if (code == "SERVER_KEY_CHANGED") return std::string(text_->serverKeyChanged);
    if (code == "SERVER_KEY_MISSING") return std::string(text_->serverKeyMissing);
    if (code == "SERVER_KEY_OF_OTHER_SERVER") return std::string(text_->serverKeyOfOtherServer);
    if (code == "SERVER_KEY_INVALID") return std::string(text_->serverKeyInvalid);
    return std::nullopt;
  }

  bool relink(Link link) {
    if (link_ == link) return false;
    link_ = link;
    return true;
  }

  void applyChannels(const Json& event) {
    const auto found = event.find("channels");
    if (found == event.end() || !found->is_array()) return;
    std::vector<std::pair<double, MenuEntry>> ordered;
    for (const auto& value : *found) {
      if (!value.is_object() || stringAt(value, "type") != "VOICE") continue;
      auto id = stringAt(value, "id");
      auto name = stringAt(value, "name");
      if (id.empty() || name.empty()) continue;
      const auto position = value.find("position");
      const auto rank = position != value.end() && position->is_number()
                            ? position->get<double>()
                            : 0.0;
      ordered.push_back({rank, MenuEntry{std::move(id), std::move(name), false}});
    }
    // Channels created after authentication arrive appended, not in server order.
    std::stable_sort(ordered.begin(), ordered.end(),
                     [](const auto& left, const auto& right) { return left.first < right.first; });
    channels_.clear();
    for (auto& entry : ordered) channels_.push_back(std::move(entry.second));
  }

  bool applyState(const Json& event) {
    const auto phase = stringAt(event, "phase");
    if (phase == "stopped") link_ = Link::disconnected;
    else if (phase == "offline") link_ = Link::reconnecting;
    else if (phase == "authenticating") link_ = Link::authenticating;
    else if (!phase.empty()) link_ = Link::ready;
    channelId_ = idAt(event, "channelId");
    // mediaActive only means an engine exists; it never promotes a pending call.
    if (!boolAt(event, "mediaActive")) mediaConnected_ = false;
    applyChannels(event);
    applyInput(event);
    applyMembers(event);
    applyPolicy(event);
    return true;
  }

  bool applyPolicy(const Json& event) {
    const auto* policy = objectAt(event, "policy");
    if (!policy) return false;
    muted_ = boolAt(*policy, "muted");
    deafened_ = boolAt(*policy, "deafened");
    serverMuted_ = boolAt(*policy, "serverMuted");
    serverDeafened_ = boolAt(*policy, "serverDeafened");
    permissionMuted_ = boolAt(*policy, "permissionMuted");
    return true;
  }

  bool applySelection(const Json& event) {
    const auto* stats = objectAt(event, "stats");
    if (!stats) return false;
    const auto unavailable = [](const Json* side) -> std::optional<std::string> {
      if (!side || !boolAt(*side, "fallback")) return std::nullopt;
      return idAt(*side, "requestedId");
    };
    unavailableInput_ = unavailable(objectAt(*stats, "input"));
    unavailableOutput_ = unavailable(objectAt(*stats, "output"));
    if (unavailableInput_ || unavailableOutput_) alert_ = detail(event);
    return true;
  }

  bool applyMicrophone(const Json& event) {
    const auto state = stringAt(event, "state");
    microphoneRefused_ = state == "denied" || state == "restricted";
    if (microphoneRefused_) alert_ = text_->microphoneRefused;
    microphonePending_ = state == "requesting";
    return true;
  }

  std::string channelName(const std::string& id) const {
    const auto found = std::find_if(channels_.begin(), channels_.end(),
                                    [&](const MenuEntry& entry) { return entry.id == id; });
    return found == channels_.end() ? id : found->name;
  }

  std::string status() const {
    switch (link_) {
      case Link::connecting: return text_->connecting;
      case Link::authenticating: return text_->authenticating;
      case Link::reconnecting: return text_->reconnecting;
      case Link::disconnected: return text_->disconnected;
      case Link::ready: break;
    }
    if (!channelId_) return text_->connected;
    if (!mediaConnected_) {
      return microphonePending_ ? std::string(text_->microphonePending) : std::string(text_->joining);
    }
    auto result = std::string(text_->inCall) + ": " + channelName(*channelId_);
    if (microphoneRefused_) result += " · " + std::string(text_->microphoneRefused);
    return result;
  }

  std::string label(const char* base, const char* note) const {
    auto result = std::string(base);
    if (note) result += " (" + std::string(note) + ")";
    return result;
  }

  std::vector<MenuEntry> entries(const Json& event, const char* key) const {
    std::vector<MenuEntry> result;
    const auto found = event.find(key);
    if (found == event.end() || !found->is_array()) return result;
    for (const auto& value : *found) {
      if (!value.is_object()) continue;
      auto id = stringAt(value, "id");
      auto name = stringAt(value, "name");
      if (id.empty() || name.empty()) continue;
      result.push_back({std::move(id), std::move(name), false});
    }
    return result;
  }

  std::vector<MenuEntry> select(const std::vector<MenuEntry>& devices,
                                const std::optional<std::string>& preference,
                                const std::optional<std::string>& unavailable) const {
    std::vector<MenuEntry> result;
    // The default row always exists, even before the first enumeration answers:
    // it is the only way to clear a preference.
    result.push_back({{}, text_->systemDefault, !preference.has_value()});
    for (const auto& device : devices) {
      auto entry = device;
      entry.selected = preference && *preference == device.id;
      // The preference is kept even while the device is gone, so it can return.
      if (unavailable && *unavailable == device.id) {
        entry.name += " (" + std::string(text_->usingDefault) + ")";
      }
      result.push_back(std::move(entry));
    }
    // A preference that no longer enumerates at all must still be visible.
    if (preference && std::none_of(devices.begin(), devices.end(), [&](const MenuEntry& device) {
          return device.id == *preference;
        })) {
      result.push_back({*preference, *preference + " (" + std::string(text_->usingDefault) + ")", true});
    }
    return result;
  }

  const Language system_;
  // Points at one of the two constant tables; changes with the language setting.
  const Strings* text_;
  std::string updateVersion_;
  bool updateNotice_ = false;
  std::optional<std::string> language_;
  Link link_ = Link::connecting;
  std::string serverName_;
  std::vector<MenuEntry> channels_;
  std::optional<std::string> channelId_;
  bool mediaConnected_ = false;
  bool muted_ = false;
  bool deafened_ = false;
  bool serverMuted_ = false;
  bool serverDeafened_ = false;
  bool permissionMuted_ = false;
  bool microphoneRefused_ = false;
  bool microphonePending_ = false;
  std::vector<MenuEntry> inputs_;
  std::vector<MenuEntry> outputs_;
  std::optional<std::string> inputPreference_;
  std::optional<std::string> outputPreference_;
  std::optional<std::string> unavailableInput_;
  std::optional<std::string> unavailableOutput_;
  std::optional<std::string> alert_;
  bool refreshDevices_ = false;
  std::string selfSession_;
  bool pushToTalk_ = false;
  std::optional<std::string> pushToTalkKey_;
  std::vector<Person> members_;
  std::vector<Occupant> occupants_;
  std::set<std::string> speakers_;
};

}  // namespace monky::light::ui
