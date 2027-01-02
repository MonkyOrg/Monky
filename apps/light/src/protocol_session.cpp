#include "protocol_session.hpp"
#include "protocol.hpp"

#include <algorithm>
#include <cctype>
#include <stdexcept>
#include <utility>

namespace monky::light {
using namespace reader;

namespace {
namespace msg = monky::protocol::message;
using namespace std::chrono_literals;

constexpr auto authTimeout = 15s;
constexpr auto rpcTimeout = 10s;
// NetworkClient uses 12s, inside the server's 20s shared heartbeat timeout.
constexpr auto pongTimeout = 12s;
constexpr auto transitionTimeout = 30s;
constexpr auto earlySignalTimeout = 5s;
constexpr std::size_t maxEarlySignals = 32;
// Requests this session gave up on, remembered so their late errors stay quiet.
constexpr std::size_t maxRetiredRequests = 64;

VoiceMode voiceMode(const Json& object) {
  const auto mode = text(object, "voiceMode");
  require(mode == "p2p" || mode == "sfu", "Unsupported voice mode");
  return mode == "p2p" ? VoiceMode::p2p : VoiceMode::sfu;
}
std::vector<std::string> replies(std::string_view type) {
  if (type == msg::SFU_GET_ROUTER_RTP_CAPABILITIES) return {std::string(msg::SFU_ROUTER_RTP_CAPABILITIES)};
  if (type == msg::SFU_CREATE_WEBRTC_TRANSPORT) return {std::string(msg::SFU_WEBRTC_TRANSPORT_CREATED)};
  if (type == msg::SFU_CONNECT_WEBRTC_TRANSPORT) return {std::string(msg::SFU_WEBRTC_TRANSPORT_CONNECTED)};
  if (type == msg::SFU_PRODUCE) return {std::string(msg::SFU_PRODUCED)};
  if (type == msg::SFU_GET_PRODUCERS) return {std::string(msg::SFU_PRODUCERS_LIST)};
  if (type == msg::SFU_CONSUME)
    return {std::string(msg::SFU_CONSUMED), std::string(msg::SFU_PRODUCER_CLOSED)};
  return {};
}
Failure cancelled() { return {FailureKind::cancelled, {}, "Voice generation retired"}; }
} // namespace

ProtocolSession::ProtocolSession(Identity identity, Callbacks callbacks, std::size_t maxIncomingMessageBytes)
    : identity_(std::move(identity)), callbacks_(std::move(callbacks)),
      maxIncomingMessageBytes_(maxIncomingMessageBytes) {
  if (maxIncomingMessageBytes_ == 0)
    throw std::invalid_argument("Incoming message limit must be positive");
  if (!callbacks_.outbound || !callbacks_.signNonce || !callbacks_.requestId || !callbacks_.event)
    throw std::invalid_argument("ProtocolSession requires all callbacks");
  std::string key = identity_.publicKeyHex;
  std::transform(key.begin(), key.end(), key.begin(), [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  });
  if (!hex(key, 88) || key.substr(0, 24) != "302a300506032b6570032100" ||
      identity_.deviceId.empty() || identity_.nickname.empty())
    throw std::invalid_argument("Invalid native authentication identity");
  identity_.publicKeyHex = std::move(key);
}

void ProtocolSession::flush() {
  if (flushing_) return;
  flushing_ = true;
  while (!effects_.empty()) {
    auto effect = std::move(effects_.front());
    effects_.pop_front();
    effect();
  }
  flushing_ = false;
}

void ProtocolSession::event(SessionEventKind kind, std::string type, Json payload) {
  SessionEvent value{kind, connection_, generation_, std::move(type), std::move(payload), std::nullopt};
  effects_.push_back([this, value = std::move(value)] {
    const auto kind = value.kind;
    const bool callScoped = kind == SessionEventKind::admitted || kind == SessionEventKind::rtcSignal ||
        kind == SessionEventKind::peerJoined || kind == SessionEventKind::peerLeft ||
        kind == SessionEventKind::rosterChanged || kind == SessionEventKind::sfuEvent ||
        kind == SessionEventKind::topologyChanged;
    if (callScoped && (value.connection != connection_ || value.generation != generation_)) return;
    if (kind == SessionEventKind::authenticated && (!online_ || !auth_ || value.connection != connection_)) return;
    if (kind == SessionEventKind::policyChanged && value.connection != connection_) return;
    if ((kind == SessionEventKind::channelsChanged || kind == SessionEventKind::occupancyChanged) &&
        value.connection != connection_) return;
    if (kind == SessionEventKind::reconnectRequested && (online_ || phase_ != SessionPhase::offline)) return;
    callbacks_.event(value);
  });
}

void ProtocolSession::failure(Failure value) {
  SessionEvent notification{SessionEventKind::failure, connection_, generation_, {}, Json::object(),
                            std::move(value)};
  effects_.push_back([this, notification = std::move(notification)] { callbacks_.event(notification); });
}

void ProtocolSession::send(std::string_view type, Json payload, std::string requestId, bool callScoped) {
  Json envelope{{"type", std::string(type)}, {"payload", std::move(payload)}};
  if (!requestId.empty()) envelope["requestId"] = requestId;
  const auto connection = connection_;
  const auto generation = generation_;
  effects_.push_back([this, connection, generation, callScoped, requestId,
                      frame = envelope.dump()] {
    if (!online_ || connection != connection_ || (callScoped && generation != generation_)) return;
    if (!requestId.empty() && requestId != authId_ && requestId != controlId_ && pending_.count(requestId) == 0 &&
        chatPending_.count(requestId) == 0)
      return;
    callbacks_.outbound(frame);
  });
}

std::string ProtocolSession::freshId() {
  auto id = callbacks_.requestId();
  if (id.empty()) throw std::invalid_argument("Request-ID factory returned an empty ID");
  // Never reuse an ID, even if an injected factory repeats across reconnects.
  return id + "-" + std::to_string(++idSerial_);
}

std::uint64_t ProtocolSession::opened(Time now, std::int64_t unixMilliseconds) {
  Flush flush{*this};
  if (online_ || phase_ == SessionPhase::stopped) {
    failure({FailureKind::invalidState, {}, "Socket opened in an invalid session state"});
    return connection_;
  }
  (void)unixMilliseconds;
  now_ = now;
  ++connection_;
  online_ = true;
  phase_ = SessionPhase::authenticating;
  reconnectDeadline_.reset();
  authId_ = freshId();
  challengeAnswered_ = false;
  signatureSent_ = false;
  boundKey_.reset();
  retired_.clear();
  authDeadline_ = now + authTimeout;
  pingDeadline_ = now + std::chrono::milliseconds(monky::protocol::limits::HEARTBEAT_INTERVAL_MS);
  pongDeadline_ = now + pongTimeout;
  Json features = Json::array();
  for (const auto feature : monky::protocol::CLIENT_FEATURES) features.push_back(std::string(feature));
  // An explicit offer, as the desktop app sends: the server binds sign-ins only for clients that ask (#821).
  Json payload{{"protocolVersion", monky::protocol::VERSION},
               {"protocolOffer", Json{{"minimumVersion", monky::protocol::MIN_CLIENT_VERSION},
                                      {"features", std::move(features)}}},
               {"publicKey", identity_.publicKeyHex},
               {"deviceId", identity_.deviceId}, {"nickname", identity_.nickname}};
  if (identity_.password) payload["password"] = *identity_.password;
  send(msg::AUTH_CONNECT, std::move(payload), authId_);
  return connection_;
}

void ProtocolSession::receive(std::uint64_t connection, std::string_view frame, Time now) {
  Flush flush{*this};
  if (!online_ || connection != connection_ || phase_ == SessionPhase::stopped) return;
  now_ = now;
  if ((authDeadline_ && now >= *authDeadline_) || (pongDeadline_ && now >= *pongDeadline_)) {
    loseConnection(now, {FailureKind::timeout, {}, "Session deadline exceeded"}, true);
    return;
  }
  try {
    require(frame.size() <= maxIncomingMessageBytes_, "Frame exceeds native protocol limit");
    auto envelope = Json::parse(frame.begin(), frame.end(), [](int depth, Json::parse_event_t, Json&) {
      require(depth <= 64, "JSON nesting exceeds native protocol limit");
      return true;
    });
    const auto type = text(envelope, "type");
    if (!relevant(type, chatWatching_ || !chatPending_.empty())) return;
    const auto& payload = field(envelope, "payload");
    require(payload.is_object(), "Expected payload object");
    const auto id = envelope.contains("requestId") ? text(envelope, "requestId") : std::string{};
    auto pending = pending_.find(id);
    if (pending != pending_.end() && now >= pending->second.deadline) {
      auto callback = std::move(pending->second.callback);
      pending_.erase(pending);
      retire(id);
      effects_.push_back([callback = std::move(callback)] {
        callback(RpcResult{{}, Json::object(), Failure{FailureKind::timeout, {}, "RPC deadline exceeded"}});
      });
      return;
    }
    dispatch(type, payload, id, now);
  } catch (const Invalid& error) {
    failure({FailureKind::malformedMessage, {}, error.what()});
  } catch (const Json::exception&) {
    // JSON exception diagnostics can contain raw wire/auth data.
    failure({FailureKind::malformedMessage, {}, "Invalid JSON message"});
  }
}

void ProtocolSession::authenticate(const Json& payload) {
  const auto& server = field(payload, "server");
  const auto& self = field(payload, "currentUser");
  const auto userId = text(self, "id");
  const auto session = text(self, "sessionId");
  require(!optionalBoolean(self, "isBot").value_or(false), "Human session authenticated as bot");
  const auto serverId = text(server, "id");
  text(server, "name");
  arrayField(server, "channels");
  for (const auto& value : server.at("channels")) {
    channel(value);
    require(text(value, "serverId") == serverId, "Foreign server channel");
  }
  const auto& restrictions = field(payload, "voiceRestrictions");
  const auto serverMuted = boolean(restrictions, "serverMuted");
  const auto serverDeafened = boolean(restrictions, "serverDeafened");
  const auto mode = server.contains("voiceMode") ? ::monky::light::voiceMode(server) : VoiceMode::p2p;
  std::optional<Json> ice;
  if (payload.contains("iceServers")) {
    arrayField(payload, "iceServers");
    for (const auto& value : payload.at("iceServers")) {
      strings(field(value, "urls"));
      require(!value.at("urls").empty(), "Empty ICE URL list");
      for (const auto* key : {"username", "credential"})
        if (value.contains(key)) require(value.at(key).is_string(), "Invalid ICE credentials");
    }
    ice = payload.at("iceServers");
  }
  auth_ = Authenticated{userId, session, server, std::move(ice), boundKey_};
  occupancy_.reset(server);
  mode_ = mode;
  policy_.serverMuted = serverMuted;
  policy_.serverDeafened = serverDeafened;
  // A new connection is in no room yet, so no room's Speak permission applies.
  policy_.permissionMuted = false;
  phase_ = SessionPhase::ready;
  authDeadline_.reset();
  authId_.clear();
  reconnectAttempt_ = 0;
  event(SessionEventKind::authenticated, std::string(msg::AUTH_SUCCESS), payload);
  publishPolicy();
}

void ProtocolSession::dispatch(const std::string& type, const Json& payload,
                               const std::string& id, Time now) {
  if (type == msg::PONG) {
    number(payload, "timestamp");
    pongDeadline_ = now + pongTimeout;
    return;
  }
  if (type == msg::SERVER_ERROR || type == msg::AUTH_FAILED) {
    const auto& message = field(payload, "message");
    require(message.is_string(), "Invalid server error detail");
    const auto code = payload.contains("code") ? text(payload, "code") : std::string{};
    if (type == msg::SERVER_ERROR) require(!code.empty(), "Missing server error code");
    Failure error{type == msg::AUTH_FAILED ? FailureKind::authentication : FailureKind::server,
                  code, message.get<std::string>()};
    if (phase_ == SessionPhase::authenticating && id == authId_) {
      loseConnection(now, error, false);
      return;
    }
    // A refused chat message answers only its request; the session is fine.
    if (const auto chat = chatPending_.find(id); !id.empty() && chat != chatPending_.end()) {
      auto callback = std::move(chat->second.callback);
      chatPending_.erase(chat);
      effects_.push_back([callback = std::move(callback), error] {
        callback(RpcResult{{}, Json::object(), error});
      });
      return;
    }
    auto found = pending_.find(id);
    if (found != pending_.end()) {
      auto callback = std::move(found->second.callback);
      pending_.erase(found);
      effects_.push_back([callback = std::move(callback), error] {
        callback(RpcResult{{}, Json::object(), error});
      });
    } else if (const auto retired = std::find(retired_.begin(), retired_.end(), id);
               !id.empty() && retired != retired_.end()) {
      // The answer to a request already given up on, such as the join that a
      // second move replaced, concerns nothing this client still does.
      retired_.erase(retired);
      return;
    }
    failure(error);
    return;
  }
  if (type == msg::AUTH_CHALLENGE) {
    if (phase_ != SessionPhase::authenticating || id != authId_ || challengeAnswered_) return;
    const auto nonceHex = text(payload, "nonce");
    require(hex(nonceHex, 64), "Invalid authentication nonce");
    Nonce nonce{};
    for (std::size_t i = 0; i < nonce.size(); ++i)
      nonce[i] = static_cast<std::uint8_t>(std::stoul(nonceHex.substr(i * 2, 2), nullptr, 16));
    const bool presented = payload.contains("serverKey");
    require(presented == payload.contains("serverSignature"), "Incomplete server key proof");
    std::optional<ServerProof> proof;
    if (presented) {
      auto key = text(payload, "serverKey");
      std::transform(key.begin(), key.end(), key.begin(), [](unsigned char c) {
        return static_cast<char>(std::tolower(c));
      });
      require(hex(key, 88) && key.substr(0, 24) == "302a300506032b6570032100", "Invalid server key");
      auto signature = text(payload, "serverSignature");
      require(hex(signature, 128), "Invalid server key signature");
      proof = ServerProof{std::move(key), std::move(signature)};
    }
    challengeAnswered_ = true;
    // The same rule as the desktop app (decideServerKey): no downgrade and no other key than the one expected
    // (the invitation's, else the pinned one), and no key of another server where a key arrives anew.
    const auto& pinned = identity_.serverKey;
    const auto& elsewhere = identity_.keysPinnedElsewhere;
    const auto invited = identity_.invitedServerKey != pinned ? identity_.invitedServerKey : std::nullopt;
    const auto& expected = invited ? invited : pinned;
    if (!proof && expected) {
      loseConnection(now, {FailureKind::authentication, "SERVER_KEY_MISSING",
                           "This server presented an identity key before and now presented none"}, false);
      return;
    }
    if (proof && expected && *expected != proof->key) {
      loseConnection(now, {FailureKind::authentication, "SERVER_KEY_CHANGED",
                           "This server's identity key changed since the last sign-in"}, false);
      return;
    }
    if (proof && (invited || !pinned) && std::find(elsewhere.begin(), elsewhere.end(), proof->key) != elsewhere.end()) {
      loseConnection(now, {FailureKind::authentication, "SERVER_KEY_OF_OTHER_SERVER",
                           "This server presented the identity key of another server of this profile"}, false);
      return;
    }
    boundKey_ = proof ? std::optional<std::string>(proof->key) : std::nullopt;
    const auto connection = connection_;
    const auto authId = authId_;
    effects_.push_back([this, nonce, proof, connection, authId] {
      if (!online_ || connection_ != connection || authId_ != authId) return;
      std::optional<std::string> signature;
      try {
        signature = callbacks_.signNonce(nonce, proof);
      } catch (const std::exception&) {
        loseConnection(now_, {FailureKind::authentication, {}, "Nonce signer failed"}, false);
        return;
      }
      if (!online_ || connection_ != connection || authId_ != authId) return;
      if (!signature) {
        loseConnection(now_, {FailureKind::authentication, "SERVER_KEY_INVALID",
                              "The server did not prove it holds the identity key it presented"}, false);
        return;
      }
      if (!hex(*signature, 128)) {
        loseConnection(now_, {FailureKind::authentication, {}, "Invalid signature encoding"}, false);
        return;
      }
      signatureSent_ = true;
      send(msg::AUTH_CHALLENGE_RESPONSE, Json{{"signature", *signature}}, authId);
    });
    return;
  }
  if (type == msg::AUTH_SUCCESS) {
    if (phase_ != SessionPhase::authenticating || id != authId_) return;
    require(signatureSent_, "Authentication success before signed response");
    authenticate(payload);
    // Reconnections of this run expect the key the first protected sign-in used; the invitation is spent.
    if (boundKey_) {
      identity_.serverKey = boundKey_;
      identity_.invitedServerKey.reset();
    }
    if (desired_) beginJoin(now, false);
    return;
  }
  if (!auth_) return;
  if (type == msg::SERVER_SHUTDOWN) {
    loseConnection(now, {FailureKind::disconnected, {}, "Server shutdown"}, true);
    return;
  }
  if (occupancy_.observe(type, payload)) event(SessionEventKind::occupancyChanged, type);
  if (type == msg::VOICE_USER_JOINED || type == msg::VOICE_RECONNECTED) {
    if (phase_ == SessionPhase::joining && id == joinId_ && type == joinReply_) {
      // Validate everything before removing the pending entry or changing media state.
      acceptAdmission(payload);
      pending_.erase(id);
      joinId_.clear();
      return;
    }
    if (const auto retired = std::find(retired_.begin(), retired_.end(), id);
        !id.empty() && retired != retired_.end()) {
      // A join given up on can be admitted all the same, as when a kick crosses
      // the join behind a move: admission does not look for kicks. A leave ends
      // the membership in whatever room it is, so it goes out only when no
      // newer join or call is left to own that membership.
      retired_.erase(retired);
      if (!desired_ && phase_ != SessionPhase::stopped && text(payload, "sessionId") == auth_->sessionId)
        send(msg::VOICE_LEAVE, Json{{"channelId", text(payload, "channelId")}});
      return;
    }
    if (type == msg::VOICE_RECONNECTED || !admission_) return;
    auto peer = joined(payload);
    if (text(payload, "channelId") != admission_->channelId || peer.sessionId == auth_->sessionId) return;
    // Administrative arrivals also carry the administrator's request ID.
    admission_->participants[peer.sessionId] = std::move(peer);
    event(SessionEventKind::peerJoined, type, payload);
    flushEarlySignals();
    return;
  }
  if (type == msg::VOICE_USER_LEFT) {
    const auto room = text(payload, "channelId");
    const auto userId = text(payload, "userId");
    const auto session = text(payload, "sessionId");
    std::optional<std::string> grant;
    if (payload.contains("reconnect")) grant = transitionId(payload.at("reconnect"));
    if (session == auth_->sessionId) {
      require(userId == auth_->userId, "Mismatched self departure user");
      if (grant && consumedTransition_ == grant) return;
      if ((!admission_ || admission_->channelId != room) &&
          !(phase_ == SessionPhase::joining && desired_ == room)) return;
      // While a join awaits its answer, a departure from the room it names can
      // only end a stay from before that join: a leave the server processed
      // first, or the room the join of a crossed move took the membership out
      // of. The server takes a connection's messages in order and answers every
      // join, so that answer decides; a refusal leaves, keeping both in step.
      // A kick, a move and a withdrawn room arrive with notices of their own.
      if (!grant && phase_ == SessionPhase::joining) return;
      if (grant && mode_ == VoiceMode::sfu && desired_ == room) {
        const bool settingsMatched = settingsTransition_ == grant;
        clearCall(cancelled());
        transition_ = Transition{*grant, room, now + transitionTimeout};
        phase_ = SessionPhase::transitioning;
        if (settingsMatched) {
          settingsTransition_ = grant;
          mode_ = VoiceMode::p2p;
          auth_->server["voiceMode"] = "p2p";
          beginJoin(now, true);
        }
      } else {
        desired_.reset();
        clearCall(cancelled());
      }
    } else if (admission_ && admission_->channelId == room) {
      auto peer = admission_->participants.find(session);
      if (peer == admission_->participants.end()) return;
      require(peer->second.userId == userId, "Mismatched departing peer");
      admission_->participants.erase(peer);
      earlySignals_.erase(std::remove_if(earlySignals_.begin(), earlySignals_.end(),
          [&](const EarlySignal& value) { return text(value.payload, "fromSessionId") == session; }),
          earlySignals_.end());
      event(SessionEventKind::peerLeft, type, payload);
    }
    return;
  }
  if (type == msg::VOICE_STATE_CHANGED) {
    const auto& value = field(payload, "voiceState");
    voiceState(value);
    if (!admission_ || text(value, "channelId") != admission_->channelId) return;
    auto peer = admission_->participants.find(text(value, "sessionId"));
    if (peer == admission_->participants.end()) return;
    require(peer->second.userId == text(value, "userId"), "Mismatched voice-state user");
    peer->second.voiceState = value;
    if (peer->first == auth_->sessionId) updatePolicy(value, controlId_.empty() || id == controlId_);
    event(SessionEventKind::rosterChanged, type, payload);
    return;
  }
  if (type == msg::VOICE_RESTRICTIONS_UPDATED) {
    const auto userId = text(payload, "userId");
    const auto muted = boolean(payload, "serverMuted");
    const auto deafened = boolean(payload, "serverDeafened");
    if (userId == auth_->userId) {
      policy_.serverMuted = muted;
      policy_.serverDeafened = deafened;
      publishPolicy();
    }
    return;
  }
  if (type == msg::ADMIN_KICK_VOICE || type == msg::MEMBER_KICKED) {
    const bool self = type == msg::ADMIN_KICK_VOICE
        ? text(payload, "targetSessionId") == auth_->sessionId
        : text(payload, "userId") == auth_->userId;
    if (!self) return;
    desired_.reset();
    clearCall({FailureKind::kicked, {}, "Removed by server"});
    event(SessionEventKind::kicked, type, payload);
    if (type == msg::MEMBER_KICKED)
      loseConnection(now, {FailureKind::kicked, {}, "Removed from server"}, false);
    return;
  }
  if (type == msg::ADMIN_MOVE_USER) {
    const auto target = text(payload, "targetSessionId");
    const auto room = text(payload, "channelId");
    // A move takes along a call, or the admission on its way to one. One that
    // crossed a leave reaches a client that hung up, and must start no call.
    if (target == auth_->sessionId && desired_) followMove(room, optionalText(payload, "moveId"), now);
    return;
  }
  if (type == msg::SERVER_SETTINGS_UPDATED) {
    handleSettings(payload, now);
    return;
  }
  if (type == msg::CHANNEL_CREATED || type == msg::CHANNEL_UPDATED) {
    const auto& value = field(payload, "channel");
    channel(value);
    require(text(value, "serverId") == text(auth_->server, "id"), "Foreign channel update");
    auto& channels = auth_->server["channels"];
    auto found = std::find_if(channels.begin(), channels.end(), [&](const Json& existing) {
      return text(existing, "id") == text(value, "id");
    });
    if (found == channels.end()) channels.push_back(value);
    else *found = value;
    if (desired_ == text(value, "id") && text(value, "type") != "VOICE") leave();
    event(SessionEventKind::channelsChanged, type, Json{{"channels", channels}});
    return;
  }
  if (type == msg::CHANNEL_DELETED) {
    const auto room = text(payload, "channelId");
    auto& channels = auth_->server["channels"];
    channels.erase(std::remove_if(channels.begin(), channels.end(), [&](const Json& value) {
      return text(value, "id") == room;
    }), channels.end());
    event(SessionEventKind::channelsChanged, type, Json{{"channels", channels}});
    if (desired_ == room) {
      // A join on its way there may already hold a membership elsewhere: the
      // one a later move replaced is admitted to the room it named. Only a
      // leave ends that membership on the server too.
      const bool joining = phase_ == SessionPhase::joining;
      desired_.reset();
      clearCall({FailureKind::cancelled, {}, "Channel no longer accessible"});
      if (joining && online_) send(msg::VOICE_LEAVE, Json{{"channelId", room}});
    }
    return;
  }
  if (type == msg::RTC_SIGNAL) {
    handleSignal(payload);
    return;
  }
  if (type == msg::CHAT_MESSAGE || type == msg::CHAT_MESSAGE_UPDATED || type == msg::CHAT_HISTORY) {
    chatReply(type, payload, id);
    return;
  }
  auto found = pending_.find(id);
  if (found != pending_.end() &&
      std::find(found->second.accepted.begin(), found->second.accepted.end(), type) != found->second.accepted.end()) {
    if (!admission_ || mode_ != VoiceMode::sfu || found->second.generation != generation_) return;
    sfu(type, payload, admission_->channelId, admission_->participants, &found->second.requestPayload);
    if (type == msg::SFU_PRODUCERS_LIST) {
      auto participants = roster(field(payload, "participants"), admission_->channelId);
      require(participants.count(auth_->sessionId) != 0 &&
              participants.at(auth_->sessionId).userId == auth_->userId, "SFU roster omits self");
      admission_->participants = std::move(participants);
      updatePolicy(admission_->participants.at(auth_->sessionId).voiceState);
      event(SessionEventKind::rosterChanged, type, payload);
    }
    auto callback = std::move(found->second.callback);
    const auto generation = generation_;
    const auto connection = connection_;
    pending_.erase(found);
    effects_.push_back([this, callback = std::move(callback), type, payload, generation, connection] {
      if (connection != connection_ || !online_)
        callback(RpcResult{{}, Json::object(), Failure{FailureKind::disconnected, {}, "Transport disconnected"}});
      else if (generation != generation_)
        callback(RpcResult{{}, Json::object(), cancelled()});
      else callback(RpcResult{type, payload, std::nullopt});
    });
    // Producer-closed may simultaneously be a consume response and a broadcast.
    if (type != msg::SFU_PRODUCER_CLOSED) return;
  }
  if (admission_ && mode_ == VoiceMode::sfu &&
      (type == msg::SFU_NEW_PRODUCER || type == msg::SFU_PRODUCER_CLOSED || type == msg::SFU_CONSUMER_CLOSED)) {
    sfu(type, payload, admission_->channelId, admission_->participants, nullptr);
    if (type == msg::SFU_NEW_PRODUCER &&
        admission_->participants.count(text(payload, "producerSessionId")) == 0) return;
    event(SessionEventKind::sfuEvent, type, payload);
  }
}

void ProtocolSession::join(std::string channelId, Time now) {
  Flush flush{*this};
  now_ = now;
  if (channelId.empty() || phase_ == SessionPhase::stopped) {
    failure({FailureKind::invalidState, {}, "Cannot join channel"});
    return;
  }
  if (desired_ == channelId &&
      (phase_ == SessionPhase::joining || phase_ == SessionPhase::admitted || transition_)) return;
  if (desired_ || admission_ || transition_) leave();
  desired_ = std::move(channelId);
  if (auth_ && online_) beginJoin(now, false);
}

void ProtocolSession::followMove(std::string room, std::optional<std::string> moveId, Time now) {
  if (desired_ == room && (phase_ == SessionPhase::joining || phase_ == SessionPhase::admitted)) return;
  // The server has already moved the membership, so the call follows it with
  // a join alone, as the desktop client does. A leave would name the old room,
  // and one crossing a second move would end the very call the server moved.
  clearCall(cancelled());
  desired_ = std::move(room);
  // Repeated in the join, so a server that moved us again meanwhile refuses
  // it rather than pulling us back out of the later room (voice-move-id).
  followedMove_ = std::move(moveId);
  beginJoin(now, false);
}

void ProtocolSession::beginJoin(Time now, bool reconnect) {
  // Only the join sent right after the move follows it; a later one (a retry
  // after reconnecting, a join of the user's) is a join of its own.
  auto followedMove = std::exchange(followedMove_, std::nullopt);
  if (!online_ || !auth_ || !desired_) return;
  const auto room = *desired_;
  const auto& channels = auth_->server.at("channels");
  if (std::none_of(channels.begin(), channels.end(), [&](const Json& value) {
        return text(value, "id") == room && text(value, "type") == "VOICE";
      })) {
    desired_.reset();
    transition_.reset();
    phase_ = SessionPhase::ready;
    failure({FailureKind::server, std::string(monky::protocol::error::CHANNEL_NOT_FOUND),
             "Desired voice channel is not accessible"});
    return;
  }
  Json payload{{"channelId", room}, {"isMuted", policy_.muted}, {"isDeafened", policy_.deafened}};
  if (followedMove && !reconnect) payload["moveId"] = std::move(*followedMove);
  if (reconnect) {
    if (!transition_ || transition_->channel != room || now >= transition_->deadline ||
        settingsTransition_ != transition_->id) return;
    payload["transitionId"] = transition_->id;
    consumedTransition_ = transition_->id;
    // Consume the local grant before sending. Failures never retry this authorization.
    transition_.reset();
    settingsTransition_.reset();
  }
  ++generation_;
  phase_ = SessionPhase::joining;
  joinPolicyRevision_ = policyRevision_;
  joinId_ = freshId();
  joinReply_ = std::string(reconnect ? msg::VOICE_RECONNECTED : msg::VOICE_USER_JOINED);
  const auto generation = generation_;
  pending_.emplace(joinId_, Pending{{joinReply_}, now + rpcTimeout, generation, payload,
    [this, generation](RpcResult result) {
      if (generation != generation_ || phase_ != SessionPhase::joining) return;
      if (result.failure) {
        // A timeout is ambiguous: serialize a leave before any later join.
        leave();
        failure(*result.failure);
      }
    }});
  send(reconnect ? msg::VOICE_RECONNECT : msg::VOICE_JOIN, std::move(payload), joinId_, true);
}

void ProtocolSession::acceptAdmission(const Json& payload) {
  auto self = joined(payload);
  require(auth_ && desired_ && self.sessionId == auth_->sessionId && self.userId == auth_->userId &&
          text(payload, "channelId") == *desired_, "Foreign admission acknowledgment");
  auto participants = roster(field(payload, "participants"), *desired_);
  require(participants.count(self.sessionId) != 0, "Admission roster omits self");
  require(participants.at(self.sessionId).userId == self.userId, "Inconsistent self roster user");
  // Restrictions can change during the server's awaited join broadcast.
  // The later physical roster, rather than the earlier join state, wins.
  const auto ownState = participants.at(self.sessionId).voiceState;
  admission_ = Admission{*desired_, mode_, std::move(participants)};
  phase_ = SessionPhase::admitted;
  policy_.serverMuted = boolean(ownState, "serverMuted");
  policy_.serverDeafened = boolean(ownState, "serverDeafened");
  policy_.permissionMuted = optionalBoolean(ownState, "permissionMuted").value_or(false);
  if (policyRevision_ == joinPolicyRevision_) {
    policy_.muted = boolean(ownState, "isMuted");
    policy_.deafened = boolean(ownState, "isDeafened");
  }
  publishPolicy();
  if (policyRevision_ != joinPolicyRevision_) {
    sendVoiceState();
  }
  event(SessionEventKind::admitted, joinReply_, payload);
  flushEarlySignals();
}

void ProtocolSession::updatePolicy(const Json& value, bool acceptManual) {
  if (acceptManual) {
    policy_.muted = boolean(value, "isMuted");
    policy_.deafened = boolean(value, "isDeafened");
  }
  policy_.serverMuted = boolean(value, "serverMuted");
  policy_.serverDeafened = boolean(value, "serverDeafened");
  policy_.permissionMuted = optionalBoolean(value, "permissionMuted").value_or(false);
  publishPolicy();
}

void ProtocolSession::sendVoiceState() {
  if (!admission_) return;
  controlId_ = freshId();
  send(msg::VOICE_STATE_UPDATE,
       Json{{"isMuted", policy_.muted}, {"isDeafened", policy_.deafened}, {"isSpeaking", false}}, controlId_, true);
}

Json VoicePolicy::describe() const {
  return {{"muted", muted}, {"deafened", deafened}, {"serverMuted", serverMuted},
          {"serverDeafened", serverDeafened}, {"permissionMuted", permissionMuted},
          {"suppressMicrophone", suppressMicrophone()}, {"suppressPlayback", suppressPlayback()}};
}

void ProtocolSession::publishPolicy() {
  event(SessionEventKind::policyChanged, {}, policy_.describe());
}

void ProtocolSession::setMuted(bool muted) {
  Flush flush{*this};
  ++policyRevision_;
  if (policy_.deafened) muteBeforeDeafen_ = muted;
  else policy_.muted = muted;
  publishPolicy();
  sendVoiceState();
}

void ProtocolSession::setDeafened(bool deafened) {
  Flush flush{*this};
  if (policy_.deafened == deafened) return;
  ++policyRevision_;
  if (deafened) {
    muteBeforeDeafen_ = policy_.muted;
    policy_.muted = true;
  } else {
    policy_.muted = muteBeforeDeafen_;
  }
  policy_.deafened = deafened;
  publishPolicy();
  sendVoiceState();
}

void ProtocolSession::retire(std::string id) {
  retired_.push_back(std::move(id));
  if (retired_.size() > maxRetiredRequests) retired_.pop_front();
}

void ProtocolSession::failPending(Failure reason) {
  auto pending = std::move(pending_);
  pending_.clear();
  for (auto& entry : pending) {
    retire(entry.first);
    auto callback = std::move(entry.second.callback);
    effects_.push_back([callback = std::move(callback), reason] {
      callback(RpcResult{{}, Json::object(), reason});
    });
  }
}

void ProtocolSession::clearCall(Failure reason) {
  const bool hadCall = admission_ || phase_ == SessionPhase::joining || transition_;
  // Speak is granted or denied per room, so the denial leaves with the call.
  const bool hadPermissionMute = std::exchange(policy_.permissionMuted, false);
  ++generation_;
  admission_.reset();
  transition_.reset();
  settingsTransition_.reset();
  joinId_.clear();
  joinReply_.clear();
  controlId_.clear();
  earlySignals_.clear();
  if (online_ && auth_) phase_ = SessionPhase::ready;
  failPending(std::move(reason));
  if (hadCall) event(SessionEventKind::teardown);
  // After the teardown, so the retired call's media never sees this policy.
  if (hadPermissionMute) publishPolicy();
}

void ProtocolSession::leave() {
  Flush flush{*this};
  const auto room = admission_ ? std::optional<std::string>(admission_->channelId) : desired_;
  const bool wasActive = admission_ || phase_ == SessionPhase::joining || transition_;
  desired_.reset();
  settingsTransition_.reset();
  clearCall(cancelled());
  if (online_ && auth_ && room && wasActive)
    send(msg::VOICE_LEAVE, Json{{"channelId", *room}});
}

void ProtocolSession::logout() {
  Flush flush{*this};
  retryAllowed_ = false;
  reconnectDeadline_.reset();
  desired_.reset();
  settingsTransition_.reset();
  clearCall(cancelled());
  failChat(cancelled());
  if (online_) send(msg::USER_LOGOUT, Json::object());
  phase_ = SessionPhase::stopped;
  authDeadline_.reset();
  pingDeadline_.reset();
  pongDeadline_.reset();
  // The owner closes the socket after observing this event (after USER_LOGOUT).
  event(SessionEventKind::disconnected, std::string(msg::USER_LOGOUT));
}

void ProtocolSession::loseConnection(Time now, Failure reason, bool retry) {
  online_ = false;
  retryAllowed_ = retry;
  settingsTransition_.reset();
  consumedTransition_.reset();
  clearCall(reason);
  failChat(reason);
  auth_.reset();
  authId_.clear();
  authDeadline_.reset();
  pingDeadline_.reset();
  pongDeadline_.reset();
  phase_ = retry ? SessionPhase::offline : SessionPhase::stopped;
  if (retry) {
    const auto count = std::size(monky::protocol::RECONNECT_DELAYS_MS);
    const auto index = std::min(reconnectAttempt_++, count - 1);
    reconnectDeadline_ = now + std::chrono::milliseconds(monky::protocol::RECONNECT_DELAYS_MS[index]);
  } else {
    desired_.reset();
    reconnectDeadline_.reset();
  }
  failure(reason);
  event(SessionEventKind::disconnected);
}

void ProtocolSession::disconnected(std::uint64_t connection, Time now) {
  Flush flush{*this};
  if (connection != connection_ || !online_) return;
  now_ = now;
  loseConnection(now, {FailureKind::disconnected, {}, "Transport disconnected"},
                 retryAllowed_ && phase_ != SessionPhase::stopped);
}

void ProtocolSession::connectFailed(Time now) {
  Flush flush{*this};
  if (online_ || phase_ == SessionPhase::stopped || reconnectDeadline_) return;
  now_ = now;
  loseConnection(now, {FailureKind::disconnected, {}, "Transport connection attempt failed"}, true);
}

void ProtocolSession::tick(Time now, std::int64_t unixMilliseconds) {
  Flush flush{*this};
  now_ = now;
  earlySignals_.erase(std::remove_if(earlySignals_.begin(), earlySignals_.end(),
      [now](const EarlySignal& value) { return now >= value.deadline; }), earlySignals_.end());
  if (authDeadline_ && now >= *authDeadline_) {
    loseConnection(now, {FailureKind::timeout, {}, "Authentication deadline exceeded"}, true);
    return;
  }
  if (pongDeadline_ && now >= *pongDeadline_) {
    loseConnection(now, {FailureKind::timeout, {}, "Heartbeat deadline exceeded"}, true);
    return;
  }
  if (transition_ && now >= transition_->deadline) {
    desired_.reset();
    settingsTransition_.reset();
    clearCall({FailureKind::timeout, std::string(monky::protocol::error::VOICE_RECONNECT_EXPIRED),
               "Voice reconnect grant expired"});
    failure({FailureKind::timeout, std::string(monky::protocol::error::VOICE_RECONNECT_EXPIRED),
             "Voice reconnect grant expired"});
  }
  std::vector<RpcCallback> expired;
  for (auto it = pending_.begin(); it != pending_.end();) {
    if (now >= it->second.deadline) {
      expired.push_back(std::move(it->second.callback));
      retire(it->first);
      it = pending_.erase(it);
    } else ++it;
  }
  for (auto it = chatPending_.begin(); it != chatPending_.end();) {
    if (now >= it->second.deadline) {
      expired.push_back(std::move(it->second.callback));
      it = chatPending_.erase(it);
    } else ++it;
  }
  for (auto& callback : expired)
    effects_.push_back([callback = std::move(callback)] {
      callback(RpcResult{{}, Json::object(), Failure{FailureKind::timeout, {}, "RPC deadline exceeded"}});
    });
  if (online_ && pingDeadline_ && now >= *pingDeadline_) {
    pingDeadline_ = now + std::chrono::milliseconds(monky::protocol::limits::HEARTBEAT_INTERVAL_MS);
    send(msg::PING, Json{{"timestamp", unixMilliseconds}});
  }
  if (reconnectDeadline_ && now >= *reconnectDeadline_) {
    reconnectDeadline_.reset();
    event(SessionEventKind::reconnectRequested);
  }
}

std::optional<ProtocolSession::Time> ProtocolSession::nextDeadline() const {
  std::optional<Time> result;
  auto consider = [&](std::optional<Time> value) {
    if (value && (!result || *value < *result)) result = value;
  };
  consider(authDeadline_);
  consider(pingDeadline_);
  consider(pongDeadline_);
  consider(reconnectDeadline_);
  if (transition_) consider(transition_->deadline);
  for (const auto& entry : pending_) consider(entry.second.deadline);
  for (const auto& entry : chatPending_) consider(entry.second.deadline);
  for (const auto& entry : earlySignals_) consider(entry.deadline);
  return result;
}

void ProtocolSession::handleSettings(const Json& payload, Time now) {
  if (!payload.contains("voiceMode")) return;
  const auto mode = ::monky::light::voiceMode(payload);
  std::optional<std::string> transition;
  if (payload.contains("voiceTransition")) transition = transitionId(payload.at("voiceTransition"));
  if (transition && consumedTransition_ == transition) return;
  if (mode == VoiceMode::sfu) settingsTransition_.reset();
  if (mode == VoiceMode::sfu && transition_) {
    desired_.reset();
    settingsTransition_.reset();
    clearCall(cancelled());
  }
  if (mode == VoiceMode::p2p && transition) {
    if (transition_) {
      require(transition_->id == *transition, "Mismatched reconnect transition");
      settingsTransition_ = transition;
      mode_ = mode;
      auth_->server["voiceMode"] = "p2p";
      beginJoin(now, true);
      return;
    }
    settingsTransition_ = transition;
    // Departure normally precedes settings. Preserve the SFU call until its
    // matching departure arrives; settings alone is not an admission grant.
    if ((admission_ || phase_ == SessionPhase::joining) && mode_ == VoiceMode::sfu) return;
  }
  if (mode == mode_) return;
  if (mode_ == VoiceMode::sfu && mode == VoiceMode::p2p && (admission_ || phase_ == SessionPhase::joining)) {
    failure({FailureKind::invalidState, {}, "SFU to P2P requires a reconnect grant"});
    return;
  }
  mode_ = mode;
  auth_->server["voiceMode"] = mode == VoiceMode::sfu ? "sfu" : "p2p";
  if (transition_ && mode != VoiceMode::p2p) {
    desired_.reset();
    settingsTransition_.reset();
    clearCall(cancelled());
  }
  if (admission_) {
    ++generation_;
    earlySignals_.clear();
    failPending(cancelled());
    admission_->mode = mode;
    event(SessionEventKind::topologyChanged, std::string(msg::SERVER_SETTINGS_UPDATED), payload);
  }
}

void ProtocolSession::handleSignal(const Json& payload) {
  if (mode_ != VoiceMode::p2p || (!admission_ && phase_ != SessionPhase::joining)) return;
  if (!signal(payload)) return;
  if (text(payload, "targetSessionId") != auth_->sessionId ||
      text(payload, "fromSessionId") == auth_->sessionId) return;
  if (admission_ && admission_->participants.count(text(payload, "fromSessionId"))) {
    event(SessionEventKind::rtcSignal, std::string(msg::RTC_SIGNAL), payload);
  } else if (earlySignals_.size() < maxEarlySignals) {
    earlySignals_.push_back(EarlySignal{payload, now_ + earlySignalTimeout});
  } else {
    failure({FailureKind::malformedMessage, {}, "Early signaling queue limit reached"});
  }
}

void ProtocolSession::flushEarlySignals() {
  if (!admission_ || mode_ != VoiceMode::p2p) return;
  for (auto it = earlySignals_.begin(); it != earlySignals_.end();) {
    if (now_ >= it->deadline) {
      it = earlySignals_.erase(it);
    } else if (admission_->participants.count(text(it->payload, "fromSessionId"))) {
      event(SessionEventKind::rtcSignal, std::string(msg::RTC_SIGNAL), it->payload);
      it = earlySignals_.erase(it);
    } else ++it;
  }
}

void ProtocolSession::watchChat(bool enabled) { chatWatching_ = enabled; }

void ProtocolSession::failChat(Failure reason) {
  auto pending = std::move(chatPending_);
  chatPending_.clear();
  for (auto& entry : pending) {
    auto callback = std::move(entry.second.callback);
    effects_.push_back([callback = std::move(callback), reason] {
      callback(RpcResult{{}, Json::object(), reason});
    });
  }
}

std::string ProtocolSession::loadChatHistory(std::string channelId, std::optional<std::int64_t> before, int limit,
                                             RpcCallback callback, Time now) {
  Flush flush{*this};
  if (!callback) throw std::invalid_argument("Chat callback is required");
  now_ = now;
  if (!online_ || !auth_ || channelId.empty() || limit < 1 ||
      limit > monky::protocol::limits::MAX_HISTORY_MESSAGES_INITIAL) {
    effects_.push_back([callback = std::move(callback)] {
      callback(RpcResult{{}, Json::object(), Failure{FailureKind::invalidState, {}, "Chat needs a session and a channel"}});
    });
    return {};
  }
  chatWatching_ = true;
  Json payload{{"channelId", channelId}, {"limit", limit}};
  if (before) payload["beforeTimestamp"] = *before;
  const auto id = freshId();
  chatPending_.emplace(id, ChatPending{std::string(msg::CHAT_HISTORY), std::move(channelId), now + rpcTimeout,
                                       std::move(callback)});
  send(msg::CHAT_LOAD_HISTORY, std::move(payload), id);
  return id;
}

std::string ProtocolSession::sendChat(std::string channelId, std::string content, RpcCallback callback, Time now) {
  Flush flush{*this};
  if (!callback) throw std::invalid_argument("Chat callback is required");
  now_ = now;
  if (!online_ || !auth_ || channelId.empty() || content.empty()) {
    effects_.push_back([callback = std::move(callback)] {
      callback(RpcResult{{}, Json::object(), Failure{FailureKind::invalidState, {}, "Chat needs a session, a channel and text"}});
    });
    return {};
  }
  chatWatching_ = true;
  const auto id = freshId();
  // chat-delivery: the server stores one message per ID even if a retry repeats it.
  Json payload{{"channelId", channelId}, {"content", std::move(content)}, {"clientMessageId", id}};
  chatPending_.emplace(id, ChatPending{std::string(msg::CHAT_MESSAGE), std::move(channelId), now + rpcTimeout,
                                       std::move(callback)});
  send(msg::CHAT_SEND, std::move(payload), id);
  return id;
}

void ProtocolSession::chatReply(const std::string& type, const Json& payload, const std::string& id) {
  auto pending = id.empty() ? chatPending_.end() : chatPending_.find(id);
  if (pending != chatPending_.end() && pending->second.reply != type) pending = chatPending_.end();
  if (type == msg::CHAT_HISTORY) {
    // Only an answer to our own request: an unsolicited history is no event.
    if (pending == chatPending_.end()) return;
    require(text(payload, "channelId") == pending->second.channelId, "Chat history for another channel");
    arrayField(payload, "messages");
    auto messages = Json::array();
    for (const auto& value : payload.at("messages")) {
      auto message = chatMessage(value);
      require(message.at("channelId") == pending->second.channelId, "Chat history mixes channels");
      messages.push_back(std::move(message));
    }
    auto callback = std::move(pending->second.callback);
    const auto channel = pending->second.channelId;
    chatPending_.erase(pending);
    effects_.push_back([callback = std::move(callback), channel, messages = std::move(messages)]() mutable {
      callback(RpcResult{std::string(msg::CHAT_HISTORY), Json{{"channelId", channel}, {"messages", std::move(messages)}},
                         std::nullopt});
    });
    return;
  }
  auto message = chatMessage(type == msg::CHAT_MESSAGE_UPDATED ? field(payload, "message") : payload);
  if (pending != chatPending_.end()) {
    require(message.at("channelId") == pending->second.channelId, "Chat message stored in another channel");
    auto callback = std::move(pending->second.callback);
    chatPending_.erase(pending);
    effects_.push_back([callback = std::move(callback), message] {
      callback(RpcResult{std::string(msg::CHAT_MESSAGE), Json{{"message", message}}, std::nullopt});
    });
  }
  // Our own message arrives only as this answer, so it is also an event:
  // an interface then learns every message the same way.
  if (chatWatching_) event(SessionEventKind::chatMessage, type, std::move(message));
}

std::string ProtocolSession::request(std::string type, Json payload, std::vector<std::string> accepted,
                                     RpcCallback callback, Time now, std::uint64_t generation) {
  Flush flush{*this};
  if (!callback) throw std::invalid_argument("RPC callback is required");
  now_ = now;
  auto reject = [&](Failure error) {
    effects_.push_back([callback = std::move(callback), error] {
      callback(RpcResult{{}, Json::object(), error});
    });
    return std::string{};
  };
  if (!online_ || !admission_ || mode_ != VoiceMode::sfu || generation != generation_)
    return reject({FailureKind::invalidState, {}, "SFU request outside admitted generation"});
  const auto allowed = replies(type);
  if (allowed.empty() || accepted.empty() ||
      std::any_of(accepted.begin(), accepted.end(), [&](const std::string& value) {
        return std::find(allowed.begin(), allowed.end(), value) == allowed.end();
      }) || std::find(accepted.begin(), accepted.end(), allowed.front()) == accepted.end())
    return reject({FailureKind::invalidState, {}, "Invalid RPC reply contract"});
  if (type == msg::SFU_CONSUME) accepted = allowed;
  try {
    require(text(payload, "channelId") == admission_->channelId, "Foreign SFU request channel");
    if (type == msg::SFU_CREATE_WEBRTC_TRANSPORT) {
      const auto direction = text(payload, "direction");
      require(direction == "send" || direction == "recv", "Invalid transport direction");
    }
    if (type == msg::SFU_CONNECT_WEBRTC_TRANSPORT || type == msg::SFU_PRODUCE || type == msg::SFU_CONSUME)
      text(payload, "transportId");
    if (type == msg::SFU_CONNECT_WEBRTC_TRANSPORT) objectField(payload, "dtlsParameters");
    if (type == msg::SFU_PRODUCE) {
      require(text(payload, "kind") == "audio", "Light only produces audio");
      objectField(payload, "rtpParameters");
      require(text(field(payload, "appData"), "mediaType") == "mic", "Light only produces microphone audio");
    }
    if (type == msg::SFU_CONSUME) {
      text(payload, "producerId");
      objectField(payload, "rtpCapabilities");
    }
  } catch (const Invalid& error) {
    return reject({FailureKind::invalidState, {}, error.what()});
  }
  const auto id = freshId();
  pending_.emplace(id, Pending{std::move(accepted), now + rpcTimeout, generation, payload, std::move(callback)});
  send(type, std::move(payload), id, true);
  return id;
}

void ProtocolSession::cancel(const std::string& requestId) {
  Flush flush{*this};
  const auto found = pending_.find(requestId);
  if (found == pending_.end()) return;
  auto callback = std::move(found->second.callback);
  pending_.erase(found);
  retire(requestId);
  effects_.push_back([callback = std::move(callback)] {
    callback(RpcResult{{}, Json::object(), cancelled()});
  });
}

bool ProtocolSession::sendSignal(Json payload, std::uint64_t generation) {
  Flush flush{*this};
  if (!admission_ || mode_ != VoiceMode::p2p || generation != generation_) return false;
  try {
    payload["fromSessionId"] = auth_->sessionId;
    require(signal(payload), "Unsupported outgoing signal");
    const auto target = text(payload, "targetSessionId");
    require(target != auth_->sessionId && admission_->participants.count(target), "Unknown signaling peer");
    send(msg::RTC_SIGNAL, std::move(payload), {}, true);
    return true;
  } catch (const Invalid& error) {
    failure({FailureKind::invalidState, {}, error.what()});
  } catch (const Json::exception&) {
    failure({FailureKind::invalidState, {}, "Invalid outgoing signal"});
  }
  return false;
}

bool ProtocolSession::sendSfuNotification(std::string type, Json payload, std::uint64_t generation) {
  Flush flush{*this};
  if (!admission_ || mode_ != VoiceMode::sfu || generation != generation_) return false;
  try {
    require(text(payload, "channelId") == admission_->channelId, "Foreign SFU channel");
    if (type == msg::SFU_PRODUCER_CLOSED) text(payload, "producerId");
    else if (type == msg::SFU_CONSUMER_CLOSED) text(payload, "consumerId");
    else {
      require(type == msg::SFU_CONSUMER_SET_PAUSED, "Unsupported SFU notification");
      text(payload, "consumerId");
      boolean(payload, "paused");
    }
    send(type, std::move(payload), {}, true);
    return true;
  } catch (const Invalid& error) {
    failure({FailureKind::invalidState, {}, error.what()});
    return false;
  }
}

} // namespace monky::light
