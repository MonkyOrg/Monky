#pragma once

#include "protocol.hpp"

#include <json.hpp>

#include <map>
#include <string>
#include <string_view>

namespace monky::light {

using Json = nlohmann::json;

// Who is in each voice channel this connection may see, for an interface to
// list. Nothing else depends on it, so unlike the roster of the own call it
// never refuses a frame: an entry it cannot read is left out.
class VoiceOccupancy final {
 public:
  // The server of a sign-in replaces everything known before it.
  void reset(const Json& server) {
    people_.clear();
    names_.clear();
    if (const auto* members = find(server, "members"); members && members->is_array()) {
      for (const auto& member : *members) remember(member);
    }
    if (const auto* states = find(server, "voiceStates"); states && states->is_object()) {
      for (const auto& state : *states) place(state);
    }
  }

  // True when what an interface lists changed; a camera turned on is not that.
  bool observe(std::string_view type, const Json& payload) {
    namespace msg = protocol::message;
    if (type == msg::VOICE_USER_LEFT) {
      const auto found = people_.find(text(payload, "sessionId"));
      // A departure from the room a move already took the person out of is late.
      if (found == people_.end() || found->second.channelId != text(payload, "channelId")) return false;
      people_.erase(found);
      return true;
    }
    if (type == msg::VOICE_STATE_CHANGED) {
      const auto* state = find(payload, "voiceState");
      // Never an arrival: one that crosses a departure would list a ghost.
      return state && people_.contains(text(*state, "sessionId")) && place(*state);
    }
    if (type != msg::VOICE_USER_JOINED && type != msg::VOICE_RECONNECTED) return false;
    const auto before = people_;
    if (const auto* user = find(payload, "user")) remember(*user);
    // Only the answer to the own join carries the whole room.
    if (const auto* roster = find(payload, "participants"); roster && roster->is_array()) {
      const auto room = text(payload, "channelId");
      std::erase_if(people_, [&](const auto& entry) { return entry.second.channelId == room; });
      for (const auto& participant : *roster) {
        if (const auto* user = find(participant, "user")) remember(*user);
        if (const auto* state = find(participant, "voiceState")) place(*state);
      }
    } else if (const auto* state = find(payload, "voiceState")) {
      place(*state);
    }
    return people_ != before;
  }

  Json describe() const {
    auto result = Json::array();
    for (const auto& [session, person] : people_) {
      const auto name = names_.find(person.userId);
      result.push_back({{"sessionId", session}, {"channelId", person.channelId},
                        {"name", name == names_.end() ? std::string() : name->second},
                        {"muted", person.muted}, {"deafened", person.deafened}});
    }
    return result;
  }

 private:
  struct Occupant {
    std::string channelId;
    std::string userId;
    bool muted = false;
    bool deafened = false;
    bool operator==(const Occupant&) const = default;
  };

  static const Json* find(const Json& object, const char* key) {
    if (!object.is_object()) return nullptr;
    const auto found = object.find(key);
    return found == object.end() ? nullptr : &*found;
  }
  static std::string text(const Json& object, const char* key) {
    const auto* value = find(object, key);
    return value && value->is_string() ? value->get<std::string>() : std::string();
  }
  static bool flag(const Json& object, const char* key) {
    const auto* value = find(object, key);
    return value && value->is_boolean() && value->get<bool>();
  }

  void remember(const Json& user) {
    auto id = text(user, "id");
    auto name = text(user, "nickname");
    if (!id.empty() && !name.empty()) names_[std::move(id)] = std::move(name);
  }

  bool place(const Json& state) {
    const auto session = text(state, "sessionId");
    Occupant person{text(state, "channelId"), text(state, "userId"),
                    flag(state, "isMuted") || flag(state, "serverMuted") || flag(state, "permissionMuted"),
                    flag(state, "isDeafened") || flag(state, "serverDeafened")};
    if (session.empty() || person.channelId.empty() || person.userId.empty()) return false;
    auto& known = people_[session];
    if (known == person) return false;
    known = std::move(person);
    return true;
  }

  std::map<std::string, Occupant> people_;
  std::map<std::string, std::string> names_;
};

}  // namespace monky::light
