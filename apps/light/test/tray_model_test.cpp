#include "ui/chat_model.hpp"
#include "ui/tray_controller.hpp"

#include <cstddef>
#include <cstdint>
#include <iostream>
#include <optional>
#include <stdexcept>
#include <string>
#include <vector>

namespace {

using monky::light::ui::Json;
using monky::light::ui::Language;
using monky::light::ui::MenuEntry;
using monky::light::ui::TrayController;
using monky::light::ui::TrayModel;
using monky::light::ui::TreeRow;

void require(bool condition, const char* message) {
  if (!condition) throw std::runtime_error(message);
}

Json channel(std::string id, std::string name, double position, std::string type = "VOICE") {
  return {{"id", std::move(id)}, {"name", std::move(name)}, {"type", std::move(type)},
          {"position", position}, {"serverId", "server"}};
}

Json authenticated() {
  return {{"event", "authenticated"}, {"userId", "user"}, {"sessionId", "user:a"},
          {"serverName", "Casa"}, {"voiceMode", "p2p"},
          {"channels", Json::array({channel("second", "Games", 1), channel("first", "General", 0),
                                    channel("text", "Chat", 0, "TEXT")})}};
}

const MenuEntry& row(const std::vector<MenuEntry>& rows, std::size_t index) {
  if (index >= rows.size()) throw std::runtime_error("The interface is missing a menu row");
  return rows[index];
}

void statusFollowsTheSession() {
  TrayModel model(Language::english);
  require(model.presentation().status == "Connecting…", "A new tray must report connecting");
  require(!model.presentation().connected, "A connecting tray must not look connected");
  require(model.apply(authenticated()), "Authentication must redraw the interface");
  auto view = model.presentation();
  require(view.status == "Connected", "An authenticated session is connected and idle");
  require(view.tooltip == "Monky Light · Casa — Connected", "The tooltip must name the server");
  require(view.connected && !view.inCall, "An idle session is connected without a call");
  require(view.canJoin && !view.canLeave, "An idle session can join but has nothing to leave");

  require(model.apply({{"event", "voice-admitted"}, {"channelId", "first"}}), "Admission must redraw");
  view = model.presentation();
  require(view.status == "Joining the channel…", "Admission alone is not an established call");
  require(!view.inCall, "The icon must not claim a call before the media connects");
  require(view.canLeave, "An admitted session can leave");

  require(model.apply({{"event", "media-connected"}}), "A connected call must redraw");
  view = model.presentation();
  require(view.status == "In a call: General", "An established call names its channel");
  require(view.inCall, "An established call must show the call icon");
  require(row(view.channels, 0).selected, "The joined channel must be marked");

  require(model.apply({{"event", "media-reconnecting"}}), "Media recovery must redraw");
  require(model.presentation().status == "Joining the channel…", "Recovery is not an active call");

  require(model.apply({{"event", "media-connected"}}), "Recovery must redraw once connected");
  require(model.apply({{"event", "voice-left"}}), "Leaving must redraw");
  view = model.presentation();
  require(view.status == "Connected" && !view.canLeave, "Leaving returns the session to idle");

  require(model.apply({{"event", "disconnected"}, {"reconnecting", true}}), "A drop must redraw");
  require(model.presentation().status == "Reconnecting…", "A recoverable drop is reconnecting");
  require(!model.presentation().connected, "A reconnecting session is not connected");
  require(model.apply({{"event", "stopped"}}), "A stopped core must redraw");
  require(model.presentation().status == "Disconnected", "A stopped core is disconnected");
}

void channelsStayInServerOrder() {
  TrayModel model(Language::english);
  model.apply(authenticated());
  auto view = model.presentation();
  require(view.channels.size() == 2, "Only voice channels belong in the interface");
  require(row(view.channels, 0).name == "General" && row(view.channels, 1).name == "Games",
          "Channels must follow their server position, not their arrival order");

  // Creating and deleting channels used to be visible only by polling the state.
  require(model.apply({{"event", "channels-changed"},
                       {"channels", Json::array({channel("third", "Study", 2),
                                                 channel("first", "Lobby", 0)})}}),
          "A channel change must redraw");
  view = model.presentation();
  require(view.channels.size() == 2, "A channel change replaces the whole list");
  require(row(view.channels, 0).name == "Lobby", "A renamed channel must show its new name");
  require(row(view.channels, 1).id == "third", "A created channel must appear");

  model.apply({{"event", "state"},
               {"phase", "ready"},
               {"channelId", nullptr},
               {"mediaActive", false},
               {"channels", Json::array({channel("first", "Lobby", 0)})}});
  require(model.presentation().channels.size() == 1, "A state snapshot also refreshes the list");
}

void serverPolicyOverridesTheControls() {
  TrayModel model(Language::english);
  model.apply(authenticated());
  auto view = model.presentation();
  require(!view.muteChecked && view.muteEnabled, "An unrestricted session controls its microphone");
  require(view.muteLabel == "Mute the microphone", "An unrestricted label carries no note");

  require(model.apply({{"event", "voice-policy"},
                       {"policy", {{"muted", true}, {"deafened", false},
                                   {"serverMuted", false}, {"serverDeafened", false}}}}),
          "A policy change must redraw");
  view = model.presentation();
  require(view.muteChecked && view.muteEnabled, "A self mute stays under the user's control");
  require(view.silenced, "A muted session must show the silenced icon");

  model.apply({{"event", "voice-policy"},
               {"policy", {{"muted", false}, {"deafened", false},
                           {"serverMuted", true}, {"serverDeafened", true}}}});
  view = model.presentation();
  require(view.muteChecked && !view.muteEnabled, "A server mute must not offer to unmute");
  require(view.deafenChecked && !view.deafenEnabled, "A server deafen must not offer to undo it");
  require(view.muteLabel == "Mute the microphone (by the server)", "A forced control says who forced it");
  require(view.deafenLabel == "Deafen (by the server)", "A forced control says who forced it");

  // A room without Speak keeps the microphone closed, whatever the user chooses.
  model.apply({{"event", "voice-policy"},
               {"policy", {{"muted", false}, {"deafened", false}, {"serverMuted", false},
                           {"serverDeafened", false}, {"permissionMuted", true}}}});
  view = model.presentation();
  require(view.muteChecked && !view.muteEnabled, "A room without Speak must not offer to unmute");
  require(view.silenced, "A microphone the room keeps closed must show the silenced icon");
  require(view.muteLabel == "Mute the microphone (no permission to speak)",
          "The mute must say the room's permission keeps it closed");
  require(view.deafenEnabled && !view.deafenChecked, "Speak says nothing about listening");
  // The state snapshot carries the same policy shape as the event.
  model.apply({{"event", "state"}, {"phase", "admitted"}, {"channelId", "first"}, {"mediaActive", true},
               {"policy", {{"muted", false}, {"deafened", false}, {"serverMuted", false},
                           {"serverDeafened", false}, {"permissionMuted", false}}}});
  view = model.presentation();
  require(!view.muteChecked && view.muteEnabled && view.muteLabel == "Mute the microphone",
          "Granting Speak must hand the microphone back to the user");

  TrayModel portuguese(Language::portuguese);
  portuguese.apply(authenticated());
  portuguese.apply({{"event", "voice-policy"}, {"policy", {{"permissionMuted", true}}}});
  require(portuguese.presentation().muteLabel == "Microfone mudo (sem permissão para falar)",
          "The Portuguese label names the missing permission");
}

void deviceRowsKeepThePreference() {
  TrayModel model(Language::english);
  model.apply(authenticated());
  require(model.takeDeviceRefresh(), "A usable session must enumerate the devices once");
  require(!model.takeDeviceRefresh(), "A refresh must only be requested once");
  auto view = model.presentation();
  require(view.inputs.size() == 1 && row(view.inputs, 0).selected,
          "The system default row exists before the first enumeration answers");

  require(model.apply({{"event", "audio-devices"},
                       {"inputs", Json::array({Json{{"id", "mic-a"}, {"name", "Headset"}},
                                               Json{{"id", "mic-b"}, {"name", "Webcam"}}})},
                       {"outputs", Json::array({Json{{"id", "out-a"}, {"name", "Speakers"}}})},
                       {"inputDeviceId", "mic-a"},
                       {"outputDeviceId", nullptr}}),
          "A device list must redraw");
  view = model.presentation();
  require(view.inputs.size() == 3, "The default row precedes the enumerated inputs");
  require(row(view.inputs, 0).name == "System default" && !row(view.inputs, 0).selected,
          "A chosen device clears the default row");
  require(row(view.inputs, 0).id.empty(), "The default row carries no device identifier");
  require(row(view.inputs, 1).selected && row(view.inputs, 1).id == "mic-a",
          "The chosen input must be marked");
  require(row(view.outputs, 0).selected, "An unset output follows the system default");

  // A removed device keeps its preference so the Light returns to it.
  require(model.apply({{"event", "audio-device-selected"},
                       {"detail", "A requested audio device is unavailable"},
                       {"stats", {{"input", {{"requestedId", "mic-a"}, {"id", nullptr},
                                             {"name", nullptr}, {"fallback", true}}},
                                  {"output", {{"requestedId", nullptr}, {"id", nullptr},
                                              {"name", nullptr}, {"fallback", false}}}}}}),
          "A device fallback must redraw");
  view = model.presentation();
  require(row(view.inputs, 1).selected, "A fallback must not drop the preference");
  require(row(view.inputs, 1).name == "Headset (unavailable, using the default)",
          "A fallback must say the device is gone");
  const auto alert = model.takeAlert();
  require(alert && *alert == "A requested audio device is unavailable", "A fallback must be reported");
  require(!model.takeAlert(), "An alert must only be shown once");

  // An unplugged device stops enumerating, and the preference must stay visible.
  model.apply({{"event", "audio-devices"},
               {"inputs", Json::array({Json{{"id", "mic-b"}, {"name", "Webcam"}}})},
               {"outputs", Json::array()},
               {"inputDeviceId", "mic-a"},
               {"outputDeviceId", nullptr}});
  view = model.presentation();
  require(view.inputs.size() == 3, "A preference that no longer enumerates must still be listed");
  require(row(view.inputs, 2).selected && row(view.inputs, 2).id == "mic-a",
          "The absent preference is the marked row");

  require(!model.apply({{"event", "audio-devices-changed"}}),
          "A device notification alone must not redraw; the new list will");
  require(model.takeDeviceRefresh(), "A device notification must ask for a new list");
}

void failuresAndPermissionsReachTheInterface() {
  TrayModel model(Language::english);
  model.apply(authenticated());
  require(!model.apply({{"event", "media-stats"}, {"stats", {{"bytes", 1}}}}),
          "Statistics must not wake the interface thread");
  require(!model.apply({{"event", "command-accepted"}, {"command", "mute"}}),
          "An accepted command must not redraw on its own");

  require(model.apply({{"event", "session-error"}, {"code", "FORBIDDEN"}, {"detail", "Channel is full"}}),
          "A session failure must reach the interface");
  const auto failure = model.takeAlert();
  require(failure && *failure == "Channel is full", "A failure must carry its detail");

  // A sign-in refused over the server's identity key is explained in the interface language (#821).
  TrayModel portuguese(Language::portuguese);
  require(portuguese.apply({{"event", "session-error"}, {"code", "SERVER_KEY_CHANGED"}, {"detail", "key changed"}}),
          "A refused server key must reach the interface");
  const auto changed = portuguese.takeAlert();
  require(changed && changed->rfind("A chave de identidade deste servidor mudou", 0) == 0,
          "A changed server key must be explained, not shown as the core's English detail");
  for (const auto* code : {"SERVER_KEY_MISSING", "SERVER_KEY_OF_OTHER_SERVER", "SERVER_KEY_INVALID"}) {
    model.apply({{"event", "session-error"}, {"code", code}, {"detail", "core detail"}});
    const auto alert = model.takeAlert();
    require(alert && *alert != "core detail" && alert->find("Monky Light did not join") != std::string::npos,
            "Every server key refusal must be explained");
  }

  require(model.apply({{"event", "microphone-permission"}, {"state", "requesting"}}),
          "A pending permission must redraw");
  model.apply({{"event", "voice-admitted"}, {"channelId", "first"}});
  require(model.presentation().status == "Waiting for microphone permission…",
          "A pending permission explains why the call is not up yet");

  require(model.apply({{"event", "microphone-permission"}, {"state", "denied"}}),
          "A refused permission must redraw");
  const auto refused = model.takeAlert();
  require(refused && *refused == "Microphone access was refused", "A refusal must be reported");
  model.apply({{"event", "media-connected"}});
  require(model.presentation().status ==
              "In a call: General · Microphone access was refused",
          "A call without a microphone must not look healthy");

  require(model.apply({{"event", "kicked"}, {"type", "ADMIN_KICK"}}), "A removal must reach the interface");
  const auto kicked = model.takeAlert();
  require(kicked && *kicked == "Removed from the channel", "A removal must be named");

  // One participant's audio failing does not take the call down with it.
  TrayModel call(Language::english);
  call.apply(authenticated());
  call.apply({{"event", "voice-admitted"}, {"channelId", "first"}});
  call.apply({{"event", "media-connected"}});
  require(call.apply({{"event", "media-error"}, {"sessionId", "peer:a"}, {"detail", "Peer audio failed"}}),
          "A participant's failure must reach the interface");
  require(call.takeAlert() == std::optional<std::string>("Peer audio failed"), "The failure must be named");
  require(call.presentation().status == "In a call: General" && call.presentation().inCall,
          "One participant's failure must not make the call look down");
  call.apply({{"event", "media-error"}, {"sessionId", ""}, {"detail", "Call failed"}});
  require(call.presentation().status == "Joining the channel…", "A failure of the call itself takes it down");
}

void portugueseFollowsTheSameStates() {
  TrayModel model(Language::portuguese);
  model.apply(authenticated());
  model.apply({{"event", "voice-admitted"}, {"channelId", "second"}});
  model.apply({{"event", "media-connected"}});
  const auto view = model.presentation();
  require(view.status == "Em chamada: Games", "The Portuguese interface reports the same state");
  require(view.tooltip == "Monky Light · Casa — Em chamada: Games",
          "The tooltip is localized with the status");
  require(row(view.inputs, 0).name == "Padrão do sistema", "The default row is localized");
}

void theControllerSendsConsoleCommands() {
  std::vector<Json> sent;
  bool quit = false;
  TrayController controller({[&](Json value) { sent.push_back(std::move(value)); }, [&] { quit = true; }},
                            Language::english);
  const auto last = [&](const char* name) -> const Json& {
    if (sent.empty()) throw std::runtime_error("The interface sent no command");
    if (sent.back().at("command") != name) throw std::runtime_error("The interface sent the wrong command");
    return sent.back();
  };

  // The interface never asks for the device list itself; the model decides when.
  require(controller.observe(authenticated()), "Authentication must redraw the interface");
  require(sent.size() == 1, "A usable session must enumerate the devices exactly once");
  last("devices");
  require(controller.presentation().status == "Connected", "The controller exposes the model state");

  controller.join("first");
  require(last("join").at("channelId") == "first", "Join must carry the chosen channel");
  controller.leave();
  require(last("leave").size() == 1, "Leave must not carry a channel");
  controller.setMuted(true);
  require(last("mute").at("enabled") == true, "Mute must carry the wanted value");
  controller.setDeafened(false);
  require(last("deafen").at("enabled") == false, "Undeafen must be an explicit false");
  controller.selectInput("mic-a");
  require(last("set-input").at("deviceId") == "mic-a", "A chosen input must carry its identifier");
  controller.selectOutput("");
  require(last("set-output").at("deviceId").is_null(),
          "The default row must clear the preference, not select an empty device");
  controller.reconnect();
  last("reconnect");

  const auto before = sent.size();
  require(!controller.observe({{"event", "media-stats"}, {"stats", Json::object()}}),
          "Statistics must not wake the interface thread");
  require(sent.size() == before, "Statistics must not command the core");
  require(!controller.observe({{"event", "audio-devices-changed"}}),
          "A device notification alone must not redraw; the new list will");
  require(sent.size() == before + 1, "A device notification must ask the core for a new list");
  last("devices");

  require(!quit, "Nothing so far asked the core to stop");
  controller.quit();
  require(quit, "Quit must reach the core");
}

Json members() {
  return {{"event", "participants"},
          {"members", Json::array({{{"sessionId", "user:a"}, {"name", "Me"}, {"self", true}, {"volume", 100}},
                                   {{"sessionId", "ana:b"}, {"name", "Ana"}, {"self", false}, {"volume", 150}},
                                   {{"sessionId", "bia:c"}, {"name", ""}, {"self", false}, {"volume", 100}}})}};
}

void pushToTalkWatchesTheKeyOnlyWhileItCanTransmit() {
  TrayModel model(Language::english);
  auto start = authenticated();
  start["inputMode"] = "push_to_talk";
  start["pushToTalkKey"] = nullptr;
  model.apply(start);
  auto view = model.presentation();
  require(view.pushToTalkChecked, "The saved input mode must reach the interface at start");
  require(view.pushToTalkLabel == "Push-to-talk (no key: choose one in Settings)",
          "Without a key the menu must say how to choose one");
  require(!view.hotkey, "No key means nothing to watch");

  require(model.apply({{"event", "push-to-talk-key"}, {"key", "F13"}}), "A new key must redraw");
  require(model.presentation().pushToTalkLabel == "Push-to-talk (key: F13)", "The menu must name the key");
  require(!model.presentation().hotkey, "Outside a call the key must not be watched");

  model.apply({{"event", "voice-admitted"}, {"channelId", "first"}});
  view = model.presentation();
  require(view.hotkey && view.hotkey->name == "F13" && view.hotkey->windows == 0x7C,
          "In a call the key must be watched with its platform code");
  require(model.apply({{"event", "input-mode"}, {"mode", "voice_activity"}}), "A mode change must redraw");
  require(!model.presentation().hotkey && !model.presentation().pushToTalkChecked,
          "Voice activity must stop watching the key");
  model.apply({{"event", "input-mode"}, {"mode", "push_to_talk"}});
  model.apply({{"event", "push-to-talk-key"}, {"key", "Mouse4"}});
  view = model.presentation();
  require(view.hotkey && view.hotkey->kind == monky::light::PushToTalkKey::Kind::mouse,
          "A side button must be watched as a mouse button");
  model.apply({{"event", "voice-left"}});
  require(!model.presentation().hotkey, "Leaving the call must stop watching the key");
}

void peopleCarrySpeechAndVolume() {
  TrayModel model(Language::english);
  model.apply(authenticated());
  model.apply({{"event", "voice-admitted"}, {"channelId", "first"}});
  model.apply({{"event", "media-connected"}});
  require(model.apply(members()), "A new roster must redraw");
  auto view = model.presentation();
  require(view.people.size() == 2, "The local user is not listed among the people to adjust");
  require(view.people[0].name == "Ana" && view.people[0].volume == 150, "A saved volume must be shown");
  require(view.people[1].name == "participant", "A nameless participant still needs a label");

  require(!model.apply({{"event", "speaking"}, {"sessionId", "ana:b"}, {"speaking", true}}),
          "Someone else's speech must not wake the interface thread");
  require(model.presentation().people[0].speaking, "The menu must show who is speaking");
  require(!model.presentation().speaking, "Someone else speaking is not the local user speaking");
  require(model.apply({{"event", "speaking"}, {"sessionId", "user:a"}, {"speaking", true}}),
          "The local user's speech changes the icon");
  require(model.presentation().speaking, "The icon must show the local user speaking");

  require(!model.apply({{"event", "participant-volume"}, {"sessionId", "ana:b"}, {"volume", 0}}),
          "A volume only appears in the menu, which is rebuilt when it opens");
  require(model.presentation().people[0].volume == 0, "A changed volume must be shown");

  auto remaining = members();
  remaining["members"].erase(1);
  model.apply(remaining);
  model.apply(members());
  require(!model.presentation().people[0].speaking, "Someone who left the call must stop speaking");
  model.apply({{"event", "voice-left"}});
  view = model.presentation();
  require(view.people.empty() && !view.speaking, "Leaving the call clears the people and the speech");
}

std::vector<std::string> labels(const std::vector<TreeRow>& rows) {
  std::vector<std::string> result;
  for (const auto& row : rows) result.push_back(std::string(static_cast<std::size_t>(row.kind), '>') + row.label);
  return result;
}

Json occupant(const char* session, const char* channel, const char* name, bool muted = false, bool deafened = false) {
  return {{"sessionId", session}, {"channelId", channel}, {"name", name}, {"muted", muted}, {"deafened", deafened}};
}

void theTreeListsEveryVoiceChannelAndItsPeople() {
  TrayController controller({[](Json) {}, [] {}}, Language::english);
  auto start = authenticated();
  start["occupants"] = Json::array({occupant("bia:a", "second", "Bia", true), occupant("caio:a", "second", "Caio", true, true),
                                    occupant("ana:b", "first", "Ana"), occupant("x:a", "first", ""),
                                    occupant("y:a", "hidden", "Nobody sees this room"), Json("not read")});
  controller.observe(start);
  auto rows = serverTree(controller.presentation());
  require(labels(rows) == std::vector<std::string>({"Casa", ">General", ">>participant", ">>Ana", ">Games",
                                                    ">>Bia (muted)", ">>Caio (deafened)"}),
          "The tree must show who is in every channel, before joining any");
  require(rows[5].mark == TreeRow::Mark::muted && rows[6].mark == TreeRow::Mark::deafened && !rows[3].heard,
          "The icons must carry the state, and nobody is heard outside a call");
  require(treeSelection(rows, std::nullopt) == 1, "The first channel is chosen at first");
  require(treeSelection(rows, rows[0]) == 1, "The server, alone before the sign-in, gives way to a channel");
  const auto bia = rows[5];

  controller.observe({{"event", "voice-admitted"}, {"channelId", "first"}});
  controller.observe({{"event", "voice-occupancy"}, {"occupants", Json::array({
      occupant("ana:b", "first", "Ana"), occupant("user:a", "first", "Me"), occupant("bia:a", "second", "Bia")})}});
  rows = serverTree(controller.presentation());
  require(rows[1].label == "General · Joining the channel…" && rows[1].current,
          "A pending call must not read as established");
  controller.observe({{"event", "media-connected"}});
  controller.observe({{"event", "participants"}, {"members", Json::array({
      {{"sessionId", "ana:b"}, {"name", "Ana"}, {"volume", 150}},
      {{"sessionId", "user:a"}, {"name", "Me"}, {"volume", 100}}})}});
  const Json speech{{"event", "speaking"}, {"sessionId", "ana:b"}, {"speaking", true}};
  require(!controller.observe(speech), "A closed window must not redraw for someone else's speech");
  controller.observe({{"event", "voice-policy"}, {"policy", {{"muted", true}}}});
  rows = serverTree(controller.presentation());
  require(labels(rows) == std::vector<std::string>({"Casa", ">General", ">>Ana · 150% (speaking)", ">>Me (you) (muted)",
                                                    ">Games", ">>Bia"}),
          "The own call must show volume, speech and the own state");
  require(rows[2].heard && rows[2].mark == TreeRow::Mark::speaking && rows[3].self && !rows[3].heard && !rows[5].heard,
          "Only the others in the own call have a volume");
  require(treeSelection(rows, std::nullopt) == 1 && treeSelection(rows, bia) == 5,
          "The chosen person stays chosen when the rows move");
  auto gone = bia;
  gone.id = "gone";
  require(treeSelection(rows, gone) == 1, "Who left gives way to the own channel");

  const Json moved{{"event", "voice-occupancy"}, {"occupants", Json::array()}};
  require(!controller.observe(moved), "A closed window must not redraw for other channels");
  controller.showTree(true);
  require(controller.observe(speech) && controller.observe(moved), "An open window must follow speech and arrivals");
  require(controller.observe({{"event", "participant-volume"}, {"sessionId", "ana:b"}, {"volume", 50}}),
          "An open window must follow a changed volume");
  require(!controller.observe({{"event", "media-stats"}}), "Measurements still must not wake the window");
  controller.showTree(false);
  require(!controller.observe(speech), "Closing the window stops the extra redraws");

  controller.observe(start);
  controller.observe({{"event", "disconnected"}, {"reconnecting", true}});
  require(labels(serverTree(controller.presentation())) == std::vector<std::string>({"Casa", ">General", ">Games"}),
          "A lost connection must not keep people it no longer knows about");
}

void theControllerGatesPushToTalk() {
  std::vector<Json> sent;
  TrayController controller({[&](Json value) { sent.push_back(std::move(value)); }, [] {}}, Language::english);
  auto start = authenticated();
  start["inputMode"] = "push_to_talk";
  controller.observe(start);
  sent.clear();
  controller.pushToTalk(true);
  controller.pushToTalk(true);
  require(sent.size() == 1 && sent.back().at("command") == "ptt" && sent.back().at("active") == true,
          "Key repeat must become a single press");
  controller.pushToTalk(false);
  require(sent.size() == 2 && sent.back().at("active") == false, "A release must be sent once");
  controller.releasePushToTalk();
  require(sent.size() == 2, "Nothing is held, so removing the hook sends nothing");
  controller.pushToTalk(true);
  controller.releasePushToTalk();
  require(sent.size() == 4 && sent.back().at("active") == false,
          "A key held while its hook is removed must still be released");
  controller.observe({{"event", "input-mode"}, {"mode", "voice_activity"}});
  controller.pushToTalk(true);
  controller.releasePushToTalk();
  require(sent.size() == 5, "Outside push-to-talk the core already released it and would refuse");

  controller.setPushToTalk(true);
  require(sent.back().at("command") == "set-input-mode" && sent.back().at("mode") == "push_to_talk",
          "The menu toggle must change the input mode");
  controller.setVolume("ana:b", 50);
  require(sent.back().at("command") == "set-volume" && sent.back().at("sessionId") == "ana:b" &&
              sent.back().at("volume") == 50,
          "A volume row must carry its session and preset");
}

Json settings(Json language, Json key = nullptr, Json input = nullptr) {
  return {{"event", "settings"}, {"language", std::move(language)}, {"inputMode", "push_to_talk"},
          {"pushToTalkKey", std::move(key)}, {"inputDeviceId", std::move(input)}, {"outputDeviceId", nullptr}};
}

void settingsReachTheInterfaceBeforeAnySignIn() {
  TrayModel model(Language::portuguese);
  require(row(model.presentation().languages, 0).selected, "Without a choice the system language is in use");
  require(model.apply(settings("en", "F13", "mic-a")), "Saved settings must redraw the interface");
  auto view = model.presentation();
  require(view.text == &monky::light::ui::kEnglish && view.status == "Connecting…",
          "A chosen language must replace the system one at once");
  require(!row(view.languages, 0).selected && row(view.languages, 2).id == "en" && row(view.languages, 2).selected,
          "The chosen language must be the marked row");
  require(view.pushToTalkChecked && view.hasPushToTalkKey && view.pushToTalkKeyName == "F13",
          "The input mode and key must be known while the server is unreachable");
  require(!row(view.inputs, 0).selected && row(view.inputs, 1).selected,
          "A device just chosen must be marked without enumerating again");
  model.apply(settings(nullptr));
  view = model.presentation();
  require(view.text == &monky::light::ui::kPortuguese && view.pushToTalkKeyName == "nenhuma" && !view.hasPushToTalkKey,
          "Clearing the choices must return to the system language and to no key");
  require(row(view.inputs, 0).selected, "A cleared device must return to the system default");
  model.apply(settings("xx"));
  require(model.presentation().text == &monky::light::ui::kPortuguese, "An unknown language must keep the system one");
}

void theSettingsPanelSendsConsoleCommands() {
  std::vector<Json> sent;
  TrayController controller({[&](Json value) { sent.push_back(std::move(value)); }, [] {}}, Language::english);
  controller.setLanguage("pt-BR");
  require(sent.back() == Json({{"command", "set-language"}, {"language", "pt-BR"}}), "A language must carry its code");
  controller.setLanguage("");
  require(sent.back().at("language").is_null(), "The first row must return to the system language");
  controller.setPushToTalkKey("F13");
  require(sent.back() == Json({{"command", "set-ptt-key"}, {"key", "F13"}}), "A pressed key must carry its name");
  controller.setPushToTalkKey(std::nullopt);
  require(sent.back().at("key").is_null(), "Removing the key must clear it");
  controller.refreshDevices();
  require(sent.back().at("command") == "devices", "Opening the panel must ask for the devices");
}

void changingServerExistsOnlyForAnApplicationStart() {
  TrayController console({[](Json) {}, [] {}}, Language::english);
  require(!console.presentation().canSwitchServer, "A command-line start has no window to ask again");
  console.switchServer();
  bool switched = false;
  TrayController application({[](Json) {}, [] {}, [&] { switched = true; }}, Language::english);
  require(application.presentation().canSwitchServer, "An application start offers to change server");
  application.switchServer();
  require(switched, "Changing server must reach the application start");
}

void startingWithTheSystemFollowsTheRegistration() {
  TrayController none({[](Json) {}, [] {}}, Language::english);
  require(!none.presentation().startupAvailable, "Without a registration the row is not offered");
  bool registered = false;
  bool refuse = false;
  monky::light::ui::Startup startup{[&] { return registered; }, [&](bool wanted) {
                                      if (refuse) throw std::runtime_error("registry is read-only");
                                      registered = wanted;
                                    }};
  TrayController controller({[](Json) {}, [] {}}, Language::english, startup);
  auto view = controller.presentation();
  require(view.startupAvailable && !view.startupChecked, "An unregistered start is offered unchecked");
  controller.setStartup(true);
  require(registered && controller.presentation().startupChecked, "Checking the row registers the start");
  registered = false;
  require(!controller.presentation().startupChecked, "The row reads the system each time, not a copy");
  refuse = true;
  controller.setStartup(true);
  const auto alert = controller.takeAlert();
  require(alert && *alert == "registry is read-only", "A refused registration must be shown");
  require(!controller.presentation().startupChecked, "A refused registration stays unchecked");
}

Json chatMessage(std::string id, std::string content, double createdAt, std::string channel = "general") {
  return {{"id", std::move(id)}, {"channelId", std::move(channel)}, {"userId", "u"}, {"author", "Ana"},
          {"content", std::move(content)}, {"createdAt", createdAt}};
}

void chatKeepsOnlyTheOpenChannelAndFormatsLines() {
  using monky::light::ui::ChatChange;
  monky::light::ui::ChatModel chat(Language::english);
  auto start = authenticated();
  start["channels"].push_back(channel("general", "general", 1, "TEXT"));
  start["channels"].push_back(channel("news", "news", 0, "TEXT"));
  require(chat.apply(start) == ChatChange::channels, "Text channels come with authentication");
  // The fixture already has "Chat" at position 0; equal positions keep the server's order.
  require(chat.channels().size() == 3 && chat.channels()[0].name == "Chat" && chat.channels()[1].name == "news" &&
              chat.channels()[2].name == "general",
          "Only text channels, in server order");

  require(chat.apply({{"event", "chat-message"}, {"message", chatMessage("x", "closed", 1)}}) == ChatChange::none,
          "Nothing is kept while no channel is open");
  const auto open = chat.open("general");
  require(open.at("command") == "chat-history" && open.at("channelId") == "general", "Opening asks for history");
  require(!chat.older(), "No older page while the first one is on its way");
  require(chat.apply({{"event", "chat-history"}, {"id", "stale"}, {"channelId", "general"},
                      {"messages", Json::array({chatMessage("s", "stale", 1)})}}) == ChatChange::none,
          "An answer to another request is ignored");
  auto deleted = chatMessage("m2", "", 2000);
  deleted["deletedAt"] = 2500;
  auto edited = chatMessage("m3", "ok", 3000);
  edited["editedAt"] = 3100;
  edited["attachments"] = Json::array({"foto.png"});
  edited["reply"] = {{"messageId", "m1"}, {"userNickname", "Bia"}, {"content", "pergunta"}};
  require(chat.apply({{"event", "chat-history"}, {"id", open.at("id")}, {"channelId", "general"},
                      {"messages", Json::array({chatMessage("m1", "oi", 1000), deleted, edited})}}) == ChatChange::reset,
          "The first page fills the window");
  auto lines = chat.lines();
  require(lines.size() == 3 && lines[0].text.find("Ana: oi") != std::string::npos, "A line shows the author and text");
  require(lines[1].text.find("(message deleted)") != std::string::npos, "A deleted message keeps its row");
  require(lines[2].text.find("(replying to Bia: pergunta)") != std::string::npos &&
              lines[2].text.find("[file: foto.png]") != std::string::npos &&
              lines[2].text.find("(edited)") != std::string::npos,
          "Replies, files and edits are marked");

  require(chat.apply({{"event", "chat-message"}, {"message", chatMessage("m4", "nova", 4000)}}) == ChatChange::appended,
          "A new message is appended, not redrawn");
  require(chat.lastChanged()->id == "m4", "The window learns which line to append");
  require(chat.apply({{"event", "chat-message"}, {"message", chatMessage("m4", "nova", 4000)}}) == ChatChange::replaced,
          "A repeated message replaces its line");
  require(chat.apply({{"event", "chat-message"}, {"message", chatMessage("o", "outro", 5000, "news")}}) == ChatChange::none,
          "Another channel's message is not shown");
  require(chat.apply({{"event", "chat-message-updated"}, {"message", chatMessage("gone", "x", 1)}}) == ChatChange::none,
          "An update outside the loaded window changes nothing");

  const auto older = chat.older();
  require(older && older->at("before") == 1000, "Older pages start before the oldest loaded message");
  require(chat.apply({{"event", "chat-history"}, {"id", older->at("id")}, {"channelId", "general"},
                      {"messages", Json::array({chatMessage("m0", "antes", 500), chatMessage("m1", "oi", 1000)})}}) ==
              ChatChange::reset && chat.lines().size() == 5 && chat.lines()[0].id == "m0",
          "An older page goes before, without repeating known messages");
  const auto empty = chat.older();
  chat.apply({{"event", "chat-history"}, {"id", empty->at("id")}, {"channelId", "general"}, {"messages", Json::array()}});
  require(!chat.canLoadOlder() && !chat.older(), "An empty older page means the start of the channel");

  require(!chat.send("   "), "Blank text is not sent");
  const auto send = chat.send("ol\xc3\xa1");
  require(send && send->at("command") == "chat-send" && send->at("channelId") == "general", "Text is sent to the open channel");
  chat.apply({{"event", "command-error"}, {"id", send->at("id")}, {"detail", "Too long"}});
  require(chat.takeAlert() == std::optional<std::string>("Too long"), "A refused message is explained");
  chat.apply({{"event", "command-error"}, {"id", "someone-else"}, {"detail", "Not ours"}});
  require(!chat.takeAlert(), "Errors of other commands are not the chat's");

  require(!chat.takeStale(), "Nothing was missed while connected");
  chat.apply({{"event", "disconnected"}, {"reconnecting", true}});
  require(!chat.takeStale(), "The history cannot be asked before the sign-in");
  chat.apply(start);
  require(chat.takeStale() && !chat.takeStale(), "After a reconnection the open channel is read again, once");

  require(chat.close() == Json{{"command", "chat-watch"}, {"enabled", false}} && chat.lines().empty() && !chat.channel(),
          "Closing stops reading and releases the messages");
}

void openChatFollowsTheLanguage() {
  using monky::light::ui::ChatChange;
  monky::light::ui::ChatModel chat(Language::english);
  const auto request = chat.open("general");
  auto edited = chatMessage("1", "oi", 1000);
  edited["editedAt"] = 2000;
  chat.apply({{"event", "chat-history"}, {"id", request.at("id")}, {"messages", Json::array({edited})}});
  require(chat.lines().at(0).text.ends_with("(edited)"), "A line starts in the system language");
  require(chat.apply(settings("pt-BR")) == ChatChange::reset, "A new language must redraw the open conversation");
  require(chat.lines().at(0).text.ends_with("(editada)"), "Loaded lines must follow the new language");
  require(chat.apply(settings("pt-BR")) == ChatChange::none, "Other settings must not redraw the conversation");
}

void pressedKeysAreFoundByTheirPlatformCode() {
  using monky::light::KeyPlatform;
  using monky::light::pushToTalkKeyFromCode;
  using Kind = monky::light::PushToTalkKey::Kind;
  const auto named = [](Kind kind, KeyPlatform platform, std::uint16_t code) {
    const auto key = pushToTalkKeyFromCode(kind, platform, code);
    return key ? key->name : std::string();
  };
  require(named(Kind::keyboard, KeyPlatform::windows, 0x7C) == "F13", "Windows must report F13 by VK_F13");
  require(named(Kind::keyboard, KeyPlatform::mac, 0x00) == "A", "The macOS code 0 is the A key, not a missing one");
  require(named(Kind::keyboard, KeyPlatform::windows, 0xA3) == "RightControl", "A right modifier must keep its side");
  require(named(Kind::mouse, KeyPlatform::windows, 1) == "Mouse4" && named(Kind::mouse, KeyPlatform::mac, 4) == "Mouse5",
          "Side buttons must be found by each platform's number");
  require(named(Kind::keyboard, KeyPlatform::windows, 0x14).empty() &&
              named(Kind::keyboard, KeyPlatform::windows, 0xA2).empty() &&
              named(Kind::mouse, KeyPlatform::mac, 2).empty(),
          "Caps Lock, the left Control and the middle button cannot be chosen");
}

void pushToTalkKeysAreNamedForBothPlatforms() {
  using monky::light::parsePushToTalkKey;
  require(!parsePushToTalkKey("CapsLock") && !parsePushToTalkKey("f13") && !parsePushToTalkKey(""),
          "Unknown, lower-case and toggling keys are refused");
  const auto letter = parsePushToTalkKey("A");
  require(letter && letter->windows == 0x41 && letter->mac == 0, "kVK_ANSI_A is zero, not missing");
  const auto modifier = parsePushToTalkKey("RightControl");
  require(modifier && modifier->windows == 0xA3 && modifier->mac == 0x3E, "Right Control maps on both systems");
  const auto windowsOnly = parsePushToTalkKey("F24");
  require(windowsOnly && !windowsOnly->mac, "macOS cannot report F24");
}

void aNewVersionIsAnnouncedOnceAndStaysOffered() {
  TrayController controller({[](Json) {}, [] {}}, Language::portuguese);
  require(controller.presentation().updateLabel.empty() && !controller.takeUpdateNotice(), "Nothing is offered before an answer");
  require(controller.offerUpdate("43.23.0-beta"), "A new version must redraw");
  require(controller.takeUpdateNotice().value_or("").ends_with(": 43.23.0-beta."), "The notice must name the version");
  require(!controller.takeUpdateNotice() && !controller.offerUpdate("43.23.0-beta") && !controller.takeUpdateNotice(),
          "The same version was announced twice");
  require(controller.presentation().updateLabel == "Baixar a versão 43.23.0-beta", "The offer must stay after the notice");
  controller.observe({{"event", "settings"}, {"language", "en"}});
  require(controller.presentation().updateLabel == "Download version 43.23.0-beta", "The offer must follow the language");
  require(controller.offerUpdate("43.23.1-beta") && controller.takeUpdateNotice(), "A newer version must be announced");
}

void malformedEventsAreIgnored() {
  TrayModel model(Language::english);
  require(!model.apply(Json::array({1, 2})), "A non-object event must be ignored");
  require(!model.apply(Json::object()), "An event without a name must be ignored");
  require(!model.apply({{"event", "authenticated-later"}}), "An unknown event must be ignored");
  require(model.apply({{"event", "authenticated"}, {"channels", "not-a-list"}}),
          "A malformed channel list must not stop the session from connecting");
  require(model.presentation().channels.empty(), "A malformed channel list yields no rows");
  require(model.presentation().status == "Connected", "A malformed payload keeps the session usable");
}

}  // namespace

int main() {
  try {
    statusFollowsTheSession();
    channelsStayInServerOrder();
    serverPolicyOverridesTheControls();
    deviceRowsKeepThePreference();
    failuresAndPermissionsReachTheInterface();
    portugueseFollowsTheSameStates();
    theControllerSendsConsoleCommands();
    pushToTalkWatchesTheKeyOnlyWhileItCanTransmit();
    peopleCarrySpeechAndVolume();
    theTreeListsEveryVoiceChannelAndItsPeople();
    theControllerGatesPushToTalk();
    settingsReachTheInterfaceBeforeAnySignIn();
    theSettingsPanelSendsConsoleCommands();
    changingServerExistsOnlyForAnApplicationStart();
    startingWithTheSystemFollowsTheRegistration();
    chatKeepsOnlyTheOpenChannelAndFormatsLines();
    openChatFollowsTheLanguage();
    pressedKeysAreFoundByTheirPlatformCode();
    pushToTalkKeysAreNamedForBothPlatforms();
    aNewVersionIsAnnouncedOnceAndStaysOffered();
    malformedEventsAreIgnored();
    std::cout << "Tray interface scenarios passed\n";
    return 0;
  } catch (const std::exception& error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
