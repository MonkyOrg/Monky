#include "protocol_session.hpp"
#include "protocol.hpp"

#include <algorithm>
#include <cctype>
#include <iostream>
#include <optional>
#include <stdexcept>
#include <tuple>
#include <utility>
#include <vector>

using namespace monky::light;
using namespace std::chrono_literals;
namespace message = monky::protocol::message;

namespace {
void check(bool condition, const char* detail) {
  if (!condition) throw std::runtime_error(detail);
}
Json member(std::string id = "self", std::string session = "self:device") {
  return {{"id", id}, {"sessionId", session}, {"clientId", "client"}, {"nickname", "Human"},
          {"status", "VOICE"}, {"joinedAt", 1000}};
}
Json voice(std::string id = "self", std::string session = "self:device", std::string room = "room") {
  return {{"userId", id}, {"sessionId", session}, {"channelId", room},
          {"isMuted", false}, {"isDeafened", false}, {"serverMuted", false}, {"serverDeafened", false},
          {"isSpeaking", false}, {"isCameraOn", false}, {"isScreenSharing", false},
          {"isSharingScreenAudio", false}};
}
Json room(std::string id = "room") {
  return {{"id", id}, {"serverId", "server"}, {"name", "Voice"}, {"type", "VOICE"},
          {"position", 0}, {"createdAt", 1000}, {"isPrivate", false},
          {"allowedRoleIds", Json::array()}, {"botCommandsEnabled", false}};
}
Json authenticated(std::string mode = "p2p") {
  return {{"currentUser", member()}, {"voiceRestrictions", {{"serverMuted", false}, {"serverDeafened", false}}},
          {"server", {{"id", "server"}, {"name", "Test"}, {"createdAt", 1000}, {"maxUsers", 20},
                      {"voiceMode", mode}, {"channels", Json::array({room(), room("other")})},
                      {"members", Json::array({member()})}, {"voiceStates", Json::object()}}},
          {"iceServers", Json::array({Json{{"urls", Json::array({"stun:example.invalid:3478"})}}})}};
}
Json admission(bool peers = true) {
  Json participants = Json::array({Json{{"user", member()}, {"voiceState", voice()}}});
  if (peers) {
    participants.push_back({{"user", member("peer", "peer:a")}, {"voiceState", voice("peer", "peer:a")}});
    participants.push_back({{"user", member("peer", "peer:b")}, {"voiceState", voice("peer", "peer:b")}});
  }
  // The optional top-level user is deliberately absent.
  return {{"channelId", "room"}, {"userId", "self"}, {"sessionId", "self:device"},
          {"voiceState", voice()}, {"participants", participants}};
}
Json offer(std::string from = "peer:a", std::string target = "self:device") {
  return {{"fromSessionId", from}, {"targetSessionId", target}, {"signalType", "offer"},
          {"sdp", {{"type", "offer"}, {"sdp", "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"}}}};
}
Json departure(std::string session = "self:device", bool reconnect = false) {
  Json result{{"channelId", "room"}, {"userId", session == "self:device" ? "self" : "peer"},
              {"sessionId", session}};
  if (reconnect) result["reconnect"] = {{"id", "transition"}, {"from", "sfu"}, {"to", "p2p"}};
  return result;
}
Json settings() {
  return {{"name", "Test"}, {"hasPassword", false}, {"voiceMode", "p2p"},
          {"voiceTransition", {{"id", "transition"}, {"from", "sfu"}, {"to", "p2p"}}}};
}
// The admission reply for a room other than the default one.
Json admissionIn(const std::string& channel) {
  auto value = admission(false);
  value["channelId"] = channel;
  value["voiceState"]["channelId"] = channel;
  value["participants"][0]["voiceState"]["channelId"] = channel;
  return value;
}

struct Fixture {
  ProtocolSession::Time now{};
  std::vector<Json> sent;
  std::vector<SessionEvent> events;
  unsigned signedCount = 0;
  ProtocolSession::Nonce signedNonce{};
  std::optional<ProtocolSession::ServerProof> signedProof;
  std::function<void(const Json&)> onSend;
  std::function<void(const SessionEvent&)> onEvent;
  ProtocolSession session;

  static ProtocolSession::Identity identity() {
    return {"302a300506032b6570032100" + std::string(64, 'a'), "independent-device", "Human", "secret",
            std::nullopt, {}, std::nullopt};
  }

  explicit Fixture(std::size_t maxIncomingMessageBytes = ProtocolSession::defaultMaxIncomingMessageBytes,
                   ProtocolSession::Identity who = identity())
      : session(std::move(who),
                {[this](const std::string& frame) {
                   const auto value = Json::parse(frame);
                   sent.push_back(value);
                   if (onSend) onSend(value);
                 },
                 [this](const ProtocolSession::Nonce& nonce, const std::optional<ProtocolSession::ServerProof>& proof)
                     -> std::optional<std::string> {
                   ++signedCount;
                   signedNonce = nonce;
                   signedProof = proof;
                   // A proof of all zeros stands for one that does not verify.
                   if (proof && proof->signature == std::string(128, '0')) return std::nullopt;
                   return std::string(128, 'b');
                 },
                 [] { return "test-id"; },
                 [this](const SessionEvent& event) {
                   events.push_back(event);
                   if (onEvent) onEvent(event);
                 }}, maxIncomingMessageBytes) {}

  void receive(std::string_view type, Json payload, std::string id = {}) {
    Json envelope{{"type", std::string(type)}, {"payload", std::move(payload)}};
    if (!id.empty()) envelope["requestId"] = std::move(id);
    session.receive(session.connection(), envelope.dump(), now);
  }
  std::string lastId() const { return sent.back().at("requestId").get<std::string>(); }
  std::size_t count(SessionEventKind kind) const {
    return static_cast<std::size_t>(std::count_if(events.begin(), events.end(), [kind](const SessionEvent& e) {
      return e.kind == kind;
    }));
  }
  std::size_t sentCount(std::string_view type) const {
    return static_cast<std::size_t>(std::count_if(sent.begin(), sent.end(), [type](const Json& value) {
      return value.at("type") == std::string(type);
    }));
  }
  void open() { session.opened(now, 123456); }
  void auth(std::string mode = "p2p") {
    open();
    const auto id = lastId();
    receive(message::AUTH_CHALLENGE, {{"nonce", std::string(64, '1')}}, id);
    receive(message::AUTH_SUCCESS, authenticated(mode), id);
    check(session.authentication().has_value(), "Authentication did not complete");
  }
  void join(bool peers = true) {
    session.join("room", now);
    receive(message::VOICE_USER_JOINED, admission(peers), lastId());
    check(session.phase() == SessionPhase::admitted, "Admission did not complete");
  }
  std::string capabilities(ProtocolSession::RpcCallback callback) {
    return session.request(std::string(message::SFU_GET_ROUTER_RTP_CAPABILITIES), {{"channelId", "room"}},
        {std::string(message::SFU_ROUTER_RTP_CAPABILITIES)}, std::move(callback), now, session.generation());
  }
  void pong() { receive(message::PONG, {{"timestamp", 1}}); }
};

void authenticationAndMalformedFrames() {
  Fixture f;
  f.open();
  const auto id = f.lastId();
  const auto& payload = f.sent.front().at("payload");
  check(payload.at("protocolVersion") == monky::protocol::VERSION, "Wrong generated protocol version");
  check(payload.at("deviceId") == "independent-device", "Device identity omitted");
  check(payload.at("publicKey").get<std::string>().size() == 88, "SPKI not transmitted");
  check(payload.at("password") == "secret" && !payload.contains("botToken"), "Not human auth");
  f.receive(message::AUTH_CHALLENGE, {{"nonce", std::string(64, '1')}}, "foreign");
  check(f.signedCount == 0, "Signed uncorrelated challenge");
  f.receive(message::AUTH_CHALLENGE, {{"nonce", std::string(64, 'x')}}, id);
  check(f.signedCount == 0 && f.count(SessionEventKind::failure) == 1, "Malformed nonce accepted");
  f.receive(message::AUTH_SUCCESS, authenticated(), id);
  check(!f.session.authentication(), "Authenticated without challenge");
  f.receive(message::AUTH_CHALLENGE, {{"nonce", std::string(64, '1')}}, id);
  check(f.signedCount == 1 && f.signedNonce.front() == 0x11, "Signed text instead of nonce bytes");
  check(f.lastId() == id && f.sent.back().at("payload").at("signature") == std::string(128, 'b'),
        "Challenge response correlation/payload incorrect");
  f.receive(message::AUTH_CHALLENGE, {{"nonce", std::string(64, '2')}}, id);
  check(f.signedCount == 1, "Repeated challenge signed twice");
  auto invalidAuth = authenticated();
  invalidAuth["currentUser"].erase("sessionId");
  f.receive(message::AUTH_SUCCESS, invalidAuth, id);
  check(!f.session.authentication(), "Missing live session accepted");
  f.receive(message::AUTH_SUCCESS, authenticated(), "foreign");
  check(!f.session.authentication(), "Foreign auth ID accepted");
  f.receive(message::AUTH_SUCCESS, authenticated(), id);
  check(f.session.authentication()->sessionId == "self:device", "Lost session identity");
  check(f.session.authentication()->iceServers.has_value(), "Lost ICE configuration");
  const auto failures = f.count(SessionEventKind::failure);
  f.session.receive(f.session.connection(), "{", f.now);
  f.receive(message::PONG, {{"timestamp", "bad"}});
  check(f.count(SessionEventKind::failure) == failures + 2, "Malformed frames not surfaced");
  // Unknown content is never dispatched or interpreted, even when payload is not an object.
  f.receive("CHAT_MESSAGE", Json::array({"<script>never execute</script>"}));
  check(f.count(SessionEventKind::failure) == failures + 2, "Unrelated content inspected");
  const Json largeOptional{{"audio", std::string(2 * 1024 * 1024, 'A')}};
  f.receive("SOUNDBOARD_PLAY", largeOptional);
  check(f.count(SessionEventKind::failure) == failures + 2 &&
        f.session.phase() == SessionPhase::ready, "Legitimate optional broadcast exceeded default capacity");
  Fixture bounded(1024 * 1024);
  bounded.auth();
  bounded.receive("SOUNDBOARD_PLAY", largeOptional);
  check(bounded.count(SessionEventKind::failure) == 1 &&
        bounded.session.phase() == SessionPhase::ready, "Configured full-message bound was not enforced safely");
}

void authoritativeAdmissionAndRouting() {
  Fixture f;
  f.auth();
  f.session.join("room", f.now);
  const auto id = f.lastId();
  auto broadcast = admission();
  broadcast.erase("participants");
  f.receive(message::VOICE_USER_JOINED, broadcast);
  check(!f.session.admission() && f.count(SessionEventKind::admitted) == 0, "Broadcast admitted self");
  f.receive(message::RTC_SIGNAL, offer());
  check(f.count(SessionEventKind::rtcSignal) == 0, "Early signal published before admission");
  f.receive(message::RTC_SIGNAL, offer("stranger"));
  auto bad = admission();
  bad["userId"] = "other";
  f.receive(message::VOICE_USER_JOINED, bad, id);
  check(!f.session.admission(), "Top-level user mismatch accepted");
  bad = admission();
  bad["sessionId"] = "self:wrong";
  f.receive(message::VOICE_USER_JOINED, bad, id);
  check(!f.session.admission(), "Top-level session mismatch accepted");
  bad = admission();
  bad["participants"][1]["voiceState"]["channelId"] = "other";
  f.receive(message::VOICE_USER_JOINED, bad, id);
  check(!f.session.admission(), "Foreign roster channel accepted");
  bad = admission();
  bad["participants"].push_back(bad["participants"][1]);
  f.receive(message::VOICE_USER_JOINED, bad, id);
  check(!f.session.admission(), "Duplicate session roster accepted");
  f.receive(message::VOICE_USER_JOINED, admission(), "foreign");
  check(!f.session.admission(), "Foreign request admitted self");
  f.receive(message::VOICE_USER_JOINED, admission(), id);
  check(f.session.admission()->participants.size() == 3, "Peers keyed by user rather than session");
  check(f.count(SessionEventKind::rtcSignal) == 1, "Known early signal not flushed");
  check(f.session.admission()->participants.count("stranger") == 0, "Signal created membership");
  f.receive(message::RTC_SIGNAL, offer("peer:a", "foreign"));
  check(f.count(SessionEventKind::rtcSignal) == 1, "Foreign target signal forwarded");
  f.receive(message::VOICE_USER_LEFT, departure("peer:a"));
  check(f.session.admission()->participants.count("peer:b") == 1, "Leaving one device removed another");
  check(f.session.admission()->participants.count("peer:a") == 0, "Peer was not removed");
  auto newPeer = Json{{"channelId", "room"}, {"userId", "peer"}, {"sessionId", "peer:c"},
                      {"voiceState", voice("peer", "peer:c")}};
  f.receive(message::VOICE_USER_JOINED, newPeer);
  check(f.session.admission()->participants.count("peer:c") == 1, "Optional user incorrectly required");
  auto outgoing = offer("fake", "peer:c");
  check(f.session.sendSignal(outgoing, f.session.generation()), "Valid session signal rejected");
  check(f.sent.back()["payload"]["fromSessionId"] == "self:device", "Sender not bound to self");
  check(!f.session.sendSignal(offer("fake", "peer"), f.session.generation()), "User ID accepted as peer ID");
  const auto generation = f.session.generation();
  f.session.leave();
  check(!f.session.sendSignal(outgoing, generation), "Late media callback resurrected departed call");
  f.receive(message::VOICE_USER_JOINED, admission(), id);
  check(!f.session.admission(), "Late admission resurrected call");
}

void policyAndRestrictions() {
  Fixture f;
  f.auth();
  f.join(false);
  f.session.setDeafened(true);
  check(f.session.policy().suppressMicrophone() && f.session.policy().suppressPlayback(), "Deafen ineffective");
  check(f.sent.back()["payload"]["isMuted"] == true, "Deafen did not mute wire state");
  f.session.setDeafened(false);
  check(!f.session.policy().muted && !f.session.policy().deafened, "Undeafen did not restore mic");
  f.session.setMuted(true);
  f.session.setDeafened(true);
  f.session.setDeafened(false);
  check(f.session.policy().muted, "Undeafen lost prior mute");
  f.receive(message::VOICE_RESTRICTIONS_UPDATED,
            {{"userId", "self"}, {"serverMuted", true}, {"serverDeafened", true}});
  f.session.setMuted(false);
  check(f.session.policy().suppressMicrophone() && f.session.policy().suppressPlayback(),
        "Manual state overrode administrator restrictions");
  auto self = voice();
  self["serverMuted"] = true;
  f.receive(message::VOICE_STATE_CHANGED, {{"voiceState", self}});
  check(f.session.policy().serverMuted && !f.session.policy().serverDeafened, "Own state restrictions ignored");
  f.receive(message::VOICE_RESTRICTIONS_UPDATED,
            {{"userId", "self"}, {"serverMuted", false}, {"serverDeafened", false}});
  check(!f.session.policy().suppressMicrophone(), "Restriction removal not applied");
  f.session.setMuted(false);
  const auto staleControl = f.lastId();
  f.session.setMuted(true);
  const auto newestControl = f.lastId();
  auto unmutedEcho = voice();
  f.receive(message::VOICE_STATE_CHANGED, {{"voiceState", unmutedEcho}}, staleControl);
  check(f.session.policy().muted, "Late state echo reopened locally muted microphone");
  auto mutedEcho = voice();
  mutedEcho["isMuted"] = true;
  f.receive(message::VOICE_STATE_CHANGED, {{"voiceState", mutedEcho}}, newestControl);
  check(f.session.policy().muted, "Newest state acknowledgment lost manual mute");
  const auto before = f.count(SessionEventKind::failure);
  self.erase("serverMuted");
  f.receive(message::VOICE_STATE_CHANGED, {{"voiceState", self}});
  check(f.count(SessionEventKind::failure) == before + 1, "Malformed restriction silently defaulted");
}

void rpcCorrelationAndCancellation() {
  Fixture f;
  f.auth("sfu");
  f.join();
  std::vector<RpcResult> results;
  auto callback = [&](RpcResult result) { results.push_back(std::move(result)); };
  const auto id = f.capabilities(callback);
  f.receive(message::SFU_PRODUCED, {{"channelId", "room"}, {"id", "wrong-type"}}, id);
  check(results.empty(), "RPC resolved wrong expected type");
  f.receive(message::SFU_ROUTER_RTP_CAPABILITIES,
            {{"channelId", "room"}, {"rtpCapabilities", {{"codecs", Json::array()}}}}, "foreign");
  check(results.empty(), "RPC resolved foreign ID");
  f.receive(message::SFU_ROUTER_RTP_CAPABILITIES,
            {{"channelId", "other"}, {"rtpCapabilities", {{"codecs", Json::array()}}}}, id);
  check(results.empty(), "RPC accepted foreign channel");
  f.receive(message::SFU_ROUTER_RTP_CAPABILITIES,
            {{"channelId", "room"}, {"rtpCapabilities", {{"codecs", Json::array()}}}}, id);
  check(results.size() == 1 && !results.back().failure, "RPC failed valid reply");
  auto consume = f.session.request(std::string(message::SFU_CONSUME),
      {{"channelId", "room"}, {"transportId", "recv"}, {"producerId", "producer"},
       {"rtpCapabilities", Json::object()}}, {std::string(message::SFU_CONSUMED)},
      callback, f.now, f.session.generation());
  f.receive(message::SFU_PRODUCER_CLOSED, {{"channelId", "room"}, {"producerId", "foreign"}}, consume);
  check(results.size() == 1, "Consume resolved wrong producer");
  f.receive(message::SFU_PRODUCER_CLOSED, {{"channelId", "room"}, {"producerId", "producer"}}, consume);
  check(results.size() == 2 && !results.back().failure &&
        results.back().type == message::SFU_PRODUCER_CLOSED, "Consume-close race not accepted");
  const auto denied = f.capabilities(callback);
  f.receive(message::SERVER_ERROR,
            {{"code", std::string(monky::protocol::error::SFU_UNAVAILABLE)}, {"message", "Unavailable"}}, denied);
  check(results.size() == 3 && results.back().failure->code == monky::protocol::error::SFU_UNAVAILABLE,
        "SERVER_ERROR did not fail RPC");
  const auto authFailed = f.capabilities(callback);
  f.receive(message::AUTH_FAILED, {{"message", "Denied"}}, authFailed);
  check(results.size() == 4 && results.back().failure->kind == FailureKind::authentication,
        "AUTH_FAILED did not fail RPC");
  const auto cancelled = f.capabilities(callback);
  f.session.cancel(cancelled);
  check(results.size() == 5 && results.back().failure->kind == FailureKind::cancelled, "Cancel omitted callback");
  f.receive(message::SFU_ROUTER_RTP_CAPABILITIES,
            {{"channelId", "room"}, {"rtpCapabilities", {{"codecs", Json::array()}}}}, cancelled);
  check(results.size() == 5, "Cancelled RPC completed twice");
  const auto quiet = f.count(SessionEventKind::failure);
  f.receive(message::SERVER_ERROR,
            {{"code", std::string(monky::protocol::error::INTERNAL_ERROR)}, {"message", "Too late"}}, cancelled);
  check(results.size() == 5 && f.count(SessionEventKind::failure) == quiet,
        "The refusal of a request already given up on was reported");
  f.receive(message::SERVER_ERROR,
            {{"code", std::string(monky::protocol::error::INTERNAL_ERROR)}, {"message", "Unknown"}}, "never-sent");
  check(f.count(SessionEventKind::failure) == quiet + 1, "An error for no request of ours went unreported");
  f.capabilities(callback);
  f.capabilities(callback);
  f.session.disconnected(f.session.connection(), f.now);
  check(results.size() == 7 && results.back().failure->kind == FailureKind::disconnected,
        "Disconnect did not cancel every pending request");
}

void deadlinesAndReconnect() {
  Fixture f;
  f.session.join("room", f.now);
  f.auth();
  check(f.session.phase() == SessionPhase::joining, "Desired room not joined after auth");
  f.receive(message::VOICE_USER_JOINED, admission(), f.lastId());
  const auto oldConnection = f.session.connection();
  const auto oldGeneration = f.session.generation();
  check(f.session.nextDeadline() == f.now + 5s, "Incorrect heartbeat deadline");
  f.now += 5s;
  f.session.tick(f.now, 999);
  check(f.sent.back()["type"] == std::string(message::PING) &&
        f.sent.back()["payload"]["timestamp"] == 999, "Missing timestamped heartbeat");
  f.pong();
  f.now += 12s;
  f.session.tick(f.now, 1000);
  check(f.session.phase() == SessionPhase::offline && !f.session.admission(), "PONG deadline did not disconnect");
  check(f.session.desiredChannel() == "room", "Unexpected disconnect lost rejoin intention");
  check(f.session.nextDeadline() == f.now + 1s, "Incorrect reconnect backoff");
  f.now += 1s;
  f.session.tick(f.now, 1001);
  check(f.count(SessionEventKind::reconnectRequested) == 1, "No reconnect intention emitted");
  f.auth();
  check(f.session.connection() != oldConnection && f.session.generation() != oldGeneration,
        "Reconnect did not retire generations");
  f.session.disconnected(oldConnection, f.now);
  check(f.session.phase() == SessionPhase::joining, "Old socket disconnected new session");
  f.receive(message::VOICE_USER_JOINED, admission(), f.lastId());

  Fixture auth;
  auth.open();
  auth.now += 10s;
  auth.pong();
  auth.now += 5s;
  auth.session.tick(auth.now, 0);
  check(auth.session.phase() == SessionPhase::offline, "Auth deadline not enforced");

  Fixture rpc;
  rpc.auth("sfu");
  rpc.join();
  std::optional<Failure> failure;
  rpc.capabilities([&](RpcResult result) { failure = result.failure; });
  rpc.now += 10s;
  rpc.pong();
  rpc.session.tick(rpc.now, 0);
  check(failure && failure->kind == FailureKind::timeout, "RPC timeout not delivered");

  Fixture join;
  join.auth();
  join.session.join("room", join.now);
  join.now += 10s;
  join.pong();
  join.session.tick(join.now, 0);
  check(!join.session.desiredChannel() && join.sentCount(message::VOICE_LEAVE) == 1,
        "Timed-out ambiguous admission was not cleaned up");
}

void kicksAndLogout() {
  Fixture f;
  f.auth();
  f.join();
  f.receive(message::ADMIN_KICK_VOICE, {{"targetSessionId", "self:device"}});
  check(!f.session.admission() && !f.session.desiredChannel(), "Kick retained automatic rejoin");
  f.session.disconnected(f.session.connection(), f.now);
  f.auth();
  check(f.session.phase() == SessionPhase::ready, "Kicked channel rejoined on reconnect");
  f.receive(message::MEMBER_KICKED, {{"userId", "self"}, {"nickname", "Human"}});
  check(f.session.phase() == SessionPhase::stopped && !f.session.nextDeadline(), "Server kick kept reconnecting");

  Fixture logout;
  logout.auth();
  logout.join();
  logout.session.logout();
  check(logout.sent.back()["type"] == std::string(message::USER_LOGOUT), "Logout not sent");
  check(logout.session.phase() == SessionPhase::stopped && !logout.session.admission(), "Logout kept call alive");
  logout.receive(message::VOICE_USER_JOINED, admission());
  check(!logout.session.admission(), "Late broadcast resurrected logged-out call");
}

void topologyTransitions() {
  Fixture p2p;
  p2p.auth();
  p2p.join();
  const auto generation = p2p.session.generation();
  p2p.receive(message::SERVER_SETTINGS_UPDATED, {{"voiceMode", "sfu"}});
  check(p2p.session.phase() == SessionPhase::admitted && p2p.session.admission()->participants.size() == 3,
        "P2P to SFU falsely dropped membership");
  check(p2p.session.generation() != generation && p2p.count(SessionEventKind::topologyChanged) == 1,
        "Topology switch did not fence media generation");
  check(p2p.sentCount(message::VOICE_LEAVE) == 0, "P2P to SFU sent unnecessary leave");

  Fixture sfu;
  sfu.auth("sfu");
  sfu.join();
  sfu.receive(message::VOICE_USER_LEFT, departure("self:device", true));
  check(!sfu.session.admission() && sfu.session.phase() == SessionPhase::transitioning, "No transition teardown");
  check(sfu.sentCount(message::VOICE_LEAVE) == 0 && sfu.sentCount(message::VOICE_RECONNECT) == 0,
        "Transition cancelled grant or reconnected before settings");
  sfu.receive(message::SERVER_SETTINGS_UPDATED, settings());
  check(sfu.sentCount(message::VOICE_RECONNECT) == 1 && sfu.session.voiceMode() == VoiceMode::p2p,
        "Matching transition did not request reconnect");
  const auto reconnect = sfu.lastId();
  check(sfu.sent.back()["payload"]["transitionId"] == "transition", "Reconnect omitted grant ID");
  sfu.receive(message::SERVER_SETTINGS_UPDATED, settings());
  sfu.receive(message::VOICE_USER_LEFT, departure("self:device", true));
  check(sfu.sentCount(message::VOICE_RECONNECT) == 1 && sfu.session.phase() == SessionPhase::joining,
        "Duplicate transition reused grant or cancelled in-flight reconnect");
  sfu.receive(message::VOICE_USER_JOINED, admission(), reconnect);
  check(!sfu.session.admission(), "Ordinary admission accepted as reconnect reply");
  sfu.receive(message::VOICE_RECONNECTED, admission(), reconnect);
  check(sfu.session.admission() && sfu.session.voiceMode() == VoiceMode::p2p, "Reconnect roster not accepted");
  sfu.receive(message::VOICE_USER_LEFT, departure("self:device", true));
  check(sfu.session.admission().has_value(), "Late duplicate transition removed new call");

  Fixture reverse;
  reverse.auth("sfu");
  reverse.join();
  reverse.receive(message::SERVER_SETTINGS_UPDATED, settings());
  check(reverse.session.admission().has_value(), "Settings alone dropped membership");
  reverse.receive(message::VOICE_USER_LEFT, departure("self:device", true));
  check(reverse.sentCount(message::VOICE_RECONNECT) == 1 && reverse.session.voiceMode() == VoiceMode::p2p,
        "Settings-first transition order unsupported");

  Fixture cancelled;
  cancelled.auth("sfu");
  cancelled.join();
  cancelled.receive(message::VOICE_USER_LEFT, departure("self:device", true));
  cancelled.session.leave();
  cancelled.receive(message::SERVER_SETTINGS_UPDATED, settings());
  check(cancelled.sentCount(message::VOICE_RECONNECT) == 0, "Manual leave did not cancel grant");

  Fixture expired;
  expired.auth("sfu");
  expired.join();
  expired.receive(message::VOICE_USER_LEFT, departure("self:device", true));
  for (unsigned i = 0; i < 6; ++i) {
    expired.now += 5s;
    expired.pong();
    expired.session.tick(expired.now, 0);
  }
  expired.receive(message::SERVER_SETTINGS_UPDATED, settings());
  check(!expired.session.desiredChannel() && expired.sentCount(message::VOICE_RECONNECT) == 0,
        "Expired grant retried or silently ordinary-joined");
}

void adversarialLifecycleEdges() {
  Fixture restricted;
  restricted.open();
  const auto authId = restricted.lastId();
  restricted.receive(message::AUTH_CHALLENGE, {{"nonce", std::string(64, '1')}}, authId);
  auto authPayload = authenticated();
  authPayload["voiceRestrictions"]["serverMuted"] = true;
  restricted.receive(message::AUTH_SUCCESS, authPayload, authId);
  check(restricted.session.policy().serverMuted, "Auth restrictions not applied");
  restricted.session.join("room", restricted.now);
  const auto joinId = restricted.lastId();
  restricted.session.setMuted(true);
  auto restrictedAdmission = admission();
  restrictedAdmission["participants"][0]["voiceState"]["serverMuted"] = true;
  restricted.receive(message::VOICE_USER_JOINED, restrictedAdmission, joinId);
  check(restricted.session.policy().muted && restricted.sent.back()["type"] == std::string(message::VOICE_STATE_UPDATE),
        "Joining response overwrote a newer local mute");
  check(restricted.session.policy().serverMuted, "Admission ignored fresher authoritative roster restrictions");
  restricted.receive(message::ADMIN_MOVE_USER, {{"targetSessionId", "self:device"}, {"channelId", "other"}});
  check(restricted.session.phase() == SessionPhase::joining &&
        restricted.session.desiredChannel() == "other", "Administrative move not readmitted");
  restricted.receive(message::VOICE_USER_LEFT, departure());
  check(restricted.session.phase() == SessionPhase::joining, "Old-room departure cancelled administrative move");

  // A move takes along a call, or the admission on its way to one. Arriving
  // after a leave it crossed, or with no call at all, it must start none.
  Fixture admitting;
  admitting.auth();
  admitting.session.join("room", admitting.now);
  admitting.receive(message::ADMIN_MOVE_USER, {{"targetSessionId", "self:device"}, {"channelId", "other"}});
  check(admitting.session.phase() == SessionPhase::joining && admitting.session.desiredChannel() == "other" &&
        admitting.sent.back()["payload"]["channelId"] == "other", "Administrative move during admission not followed");
  Fixture left;
  left.auth();
  left.join();
  left.session.leave();
  const auto leaveSent = left.sent.size();
  left.receive(message::ADMIN_MOVE_USER, {{"targetSessionId", "self:device"}, {"channelId", "other"}});
  check(left.sent.size() == leaveSent && left.session.phase() == SessionPhase::ready &&
        !left.session.desiredChannel(), "Administrative move rejoined a call that was left");
  Fixture idle;
  idle.auth();
  const auto idleSent = idle.sent.size();
  idle.receive(message::ADMIN_MOVE_USER, {{"targetSessionId", "self:device"}, {"channelId", "other"}});
  check(idle.sent.size() == idleSent && !idle.session.desiredChannel(), "Administrative move started a call");

  // Moved twice before the first join is answered (#841): each join names the
  // move it follows, so the server can refuse the one the second overtook.
  Fixture twice;
  twice.auth();
  twice.join();
  twice.receive(message::ADMIN_MOVE_USER,
      {{"targetSessionId", "self:device"}, {"channelId", "other"}, {"moveId", "move-1"}});
  check(twice.sent.back()["payload"]["channelId"] == "other" && twice.sent.back()["payload"]["moveId"] == "move-1",
        "A join following a move did not name it");
  twice.receive(message::ADMIN_MOVE_USER,
      {{"targetSessionId", "self:device"}, {"channelId", "room"}, {"moveId", "move-2"}});
  check(twice.sent.back()["payload"]["channelId"] == "room" && twice.sent.back()["payload"]["moveId"] == "move-2" &&
        twice.sentCount(message::VOICE_LEAVE) == 0, "The later join did not name the later move, or left a room");
  twice.session.join("other", twice.now);
  check(twice.sent.back()["type"] == std::string(message::VOICE_JOIN) && !twice.sent.back()["payload"].contains("moveId"),
        "A join of the user's own named a spent move");

  Fixture peer;
  peer.auth();
  peer.join(false);
  peer.receive(message::VOICE_USER_JOINED,
      {{"channelId", "room"}, {"userId", "peer"}, {"sessionId", "peer:a"},
       {"voiceState", voice("peer", "peer:a")}}, "administrator-request");
  check(peer.session.admission()->participants.count("peer:a") == 1,
        "Correlated administrative broadcast discarded");
  peer.receive(message::CHANNEL_DELETED, {{"channelId", "room"}});
  check(!peer.session.admission() && !peer.session.desiredChannel(), "Deleted channel retained a call");

  Fixture bounded;
  bounded.auth();
  bounded.session.join("room", bounded.now);
  const auto boundedId = bounded.lastId();
  for (unsigned i = 0; i < 33; ++i) bounded.receive(message::RTC_SIGNAL, offer("stranger-" + std::to_string(i)));
  check(bounded.count(SessionEventKind::failure) == 1, "Early signaling was not bounded");
  bounded.now += 5s;
  bounded.session.tick(bounded.now, 0);
  bounded.receive(message::VOICE_USER_JOINED, admission(), boundedId);
  check(bounded.count(SessionEventKind::rtcSignal) == 0, "Unknown early peers were published");

  Fixture backoff;
  backoff.session.connectFailed(backoff.now);
  check(backoff.session.nextDeadline() == backoff.now + 1s, "Initial dial failure not retried");
  backoff.now += 1s;
  backoff.session.tick(backoff.now, 0);
  backoff.session.connectFailed(backoff.now);
  check(backoff.session.nextDeadline() == backoff.now + 2s, "Second dial failure backoff incorrect");

  Fixture late;
  late.auth("sfu");
  late.join();
  std::optional<Failure> lateFailure;
  const auto lateId = late.capabilities([&](RpcResult result) { lateFailure = result.failure; });
  late.now += 10s;
  late.receive(message::SFU_ROUTER_RTP_CAPABILITIES,
      {{"channelId", "room"}, {"rtpCapabilities", {{"codecs", Json::array()}}}}, lateId);
  check(lateFailure && lateFailure->kind == FailureKind::timeout, "Late reply beat deadline without tick");

  Fixture noFallback;
  noFallback.auth("sfu");
  noFallback.join();
  noFallback.receive(message::SERVER_SETTINGS_UPDATED, {{"voiceMode", "p2p"}});
  check(noFallback.session.voiceMode() == VoiceMode::sfu && noFallback.session.admission(),
        "SFU silently fell back without reconnect grant");
  noFallback.receive(message::VOICE_USER_LEFT, departure("self:device", true));
  noFallback.receive(message::SERVER_SETTINGS_UPDATED, {{"voiceMode", "sfu"}});
  noFallback.receive(message::SERVER_SETTINGS_UPDATED, settings());
  check(noFallback.sentCount(message::VOICE_RECONNECT) == 0,
        "Subsequent topology change did not invalidate old grant");

  Fixture failedGrant;
  failedGrant.auth("sfu");
  failedGrant.join();
  failedGrant.receive(message::VOICE_USER_LEFT, departure("self:device", true));
  failedGrant.receive(message::SERVER_SETTINGS_UPDATED, settings());
  const auto reconnectId = failedGrant.lastId();
  failedGrant.receive(message::SERVER_ERROR,
      {{"code", std::string(monky::protocol::error::VOICE_RECONNECT_EXPIRED)}, {"message", "Expired"}}, reconnectId);
  failedGrant.receive(message::SERVER_SETTINGS_UPDATED, settings());
  check(failedGrant.sentCount(message::VOICE_RECONNECT) == 1 && !failedGrant.session.desiredChannel(),
        "Rejected one-use reconnect was retried");

  Fixture roster;
  roster.auth("sfu");
  roster.join();
  std::optional<Failure> cancelledReply;
  const auto rosterId = roster.session.request(std::string(message::SFU_GET_PRODUCERS),
      {{"channelId", "room"}}, {std::string(message::SFU_PRODUCERS_LIST)},
      [&](RpcResult result) { cancelledReply = result.failure; }, roster.now, roster.session.generation());
  roster.onEvent = [&](const SessionEvent& event) {
    if (event.kind == SessionEventKind::rosterChanged) roster.session.leave();
  };
  roster.receive(message::SFU_PRODUCERS_LIST,
      {{"channelId", "room"}, {"producers", Json::array()}, {"participants", admission()["participants"]}}, rosterId);
  check(cancelledReply && cancelledReply->kind == FailureKind::cancelled,
        "Reentrant teardown allowed queued successful RPC to recreate media");
}

void channelListAnnouncements() {
  Fixture fixture;
  fixture.auth();
  check(fixture.count(SessionEventKind::channelsChanged) == 0, "Authentication announced a channel change");
  fixture.receive(message::CHANNEL_CREATED, {{"channel", room("third")}});
  check(fixture.count(SessionEventKind::channelsChanged) == 1, "A created channel was not announced");
  const auto& created = fixture.events.back().payload.at("channels");
  check(created.size() == 3, "The announcement must carry the whole list");
  check(created.back().at("id") == "third", "The created channel is missing from the announcement");

  auto renamed = room("other");
  renamed["name"] = "Renamed";
  fixture.receive(message::CHANNEL_UPDATED, {{"channel", renamed}});
  check(fixture.count(SessionEventKind::channelsChanged) == 2, "A renamed channel was not announced");
  const auto& updated = fixture.events.back().payload.at("channels");
  check(updated.size() == 3, "A rename must not duplicate the channel");
  check(updated.at(1).at("name") == "Renamed", "The rename is missing from the announcement");

  // A channel from another server must not reach an interface as a real change.
  auto foreign = room("intruder");
  foreign["serverId"] = "elsewhere";
  const auto failures = fixture.count(SessionEventKind::failure);
  fixture.receive(message::CHANNEL_UPDATED, {{"channel", foreign}});
  check(fixture.count(SessionEventKind::channelsChanged) == 2,
        "A foreign channel was announced as a change");
  check(fixture.count(SessionEventKind::failure) == failures + 1,
        "A foreign channel was refused in silence");

  fixture.join();
  fixture.receive(message::CHANNEL_DELETED, {{"channelId", "third"}});
  check(fixture.count(SessionEventKind::channelsChanged) == 3, "A deleted channel was not announced");
  check(fixture.events.back().payload.at("channels").size() == 2, "The deletion is missing from the list");
  check(fixture.session.phase() == SessionPhase::admitted, "Deleting another channel ended the call");

  // The interface has to learn the list changed before the call is torn down.
  const auto before = fixture.events.size();
  fixture.receive(message::CHANNEL_DELETED, {{"channelId", "room"}});
  check(fixture.events.at(before).kind == SessionEventKind::channelsChanged,
        "The vanished channel must be reported before its call is cleared");
  check(fixture.count(SessionEventKind::teardown) == 1, "Deleting the joined channel kept the call");
  check(!fixture.session.admission().has_value(), "The admission outlived its channel");
}

void synchronousReentrancy() {
  Fixture f;
  f.onSend = [&](const Json& frame) {
    const auto type = frame.at("type").get<std::string>();
    const auto id = frame.contains("requestId") ? frame.at("requestId").get<std::string>() : "";
    if (type == message::AUTH_CONNECT)
      f.receive(message::AUTH_CHALLENGE, {{"nonce", std::string(64, '1')}}, id);
    else if (type == message::AUTH_CHALLENGE_RESPONSE)
      f.receive(message::AUTH_SUCCESS, authenticated("sfu"), id);
    else if (type == message::VOICE_JOIN)
      f.receive(message::VOICE_USER_JOINED, admission(), id);
    else if (type == message::SFU_GET_ROUTER_RTP_CAPABILITIES)
      f.receive(message::SFU_ROUTER_RTP_CAPABILITIES,
          {{"channelId", "room"}, {"rtpCapabilities", {{"codecs", Json::array()}}}}, id);
  };
  f.open();
  f.session.join("room", f.now);
  check(f.session.admission().has_value(), "Synchronous auth/admission callback raced state registration");
  unsigned completed = 0;
  f.capabilities([&](RpcResult result) {
    check(!result.failure, "Synchronous RPC failed");
    ++completed;
    f.session.leave();
  });
  check(completed == 1 && !f.session.admission(), "Reentrant callback invalidated pending iteration");

  Fixture abandoned;
  abandoned.auth();
  abandoned.session.join("room", abandoned.now);
  const auto id = abandoned.lastId();
  abandoned.receive(message::RTC_SIGNAL, offer());
  abandoned.onEvent = [&](const SessionEvent& event) {
    if (event.kind == SessionEventKind::policyChanged) abandoned.session.leave();
  };
  abandoned.receive(message::VOICE_USER_JOINED, admission(), id);
  check(!abandoned.session.admission() && abandoned.count(SessionEventKind::admitted) == 0 &&
        abandoned.count(SessionEventKind::rtcSignal) == 0, "Queued event resurrected a reentrantly departed call");
}

// A newer server sends values and fields this client has no use for: they pass
// unread, never a reason to refuse the session or the call (Tolerant Reader).
void toleratesServerGrowth() {
  Fixture f;
  f.open();
  const auto id = f.lastId();
  f.receive(message::AUTH_CHALLENGE, {{"nonce", std::string(64, '1')}}, id);
  auto grown = authenticated();
  auto forum = room("forum");
  forum["type"] = "FORUM";
  Json stage{{"id", "stage"}, {"serverId", "server"}, {"name", "Stage"}, {"type", "STAGE"}};
  grown["server"]["channels"].push_back(forum);
  grown["server"]["channels"].push_back(stage);
  grown["server"].erase("createdAt");
  grown["server"].erase("maxUsers");
  // Other members and the server's calls are read by no part of this client.
  grown["server"]["members"].push_back({{"id", "away"}, {"status", "AWAY"}, {"brb", true}});
  auto idle = voice("peer", "peer:idle", "afk");
  idle["connectionHealth"] = "idle";
  idle.erase("isSpeaking");
  grown["server"]["voiceStates"] = {{"peer:idle", idle}, {"peer:next", {{"connectionHealth", "warming"}}}};
  grown["currentUser"]["status"] = "AWAY";
  grown["currentUser"].erase("clientId");
  grown["currentUser"]["customStatus"] = {{"color", "#33aa66"}, {"showEmoji", false}, {"showTag", false}};
  f.receive(message::AUTH_SUCCESS, grown, id);
  check(f.session.authentication().has_value(), "A forum, an idle call or a new status refused the session");
  check(f.count(SessionEventKind::failure) == 0, "Unread server growth was reported as malformed");

  // Every channel is listed; only voice rooms take a call.
  f.session.join("forum", f.now);
  check(f.sentCount(message::VOICE_JOIN) == 0 && f.session.phase() == SessionPhase::ready &&
        f.events.back().failure->code == monky::protocol::error::CHANNEL_NOT_FOUND, "A forum was joined as a voice room");
  const auto refused = f.count(SessionEventKind::failure);
  auto created = room("posts");
  created["type"] = "FORUM";
  created.erase("allowedRoleIds");
  f.receive(message::CHANNEL_CREATED, {{"channel", created}});
  check(f.count(SessionEventKind::failure) == refused && f.count(SessionEventKind::channelsChanged) == 1,
        "A new forum was refused instead of listed");

  // A listen-only call is idle, and a member's voice state lacks fields only
  // other clients draw.
  f.session.join("room", f.now);
  auto roster = admission();
  roster["participants"][1]["voiceState"]["connectionHealth"] = "idle";
  roster["participants"][1]["voiceState"].erase("isCameraOn");
  roster["participants"][1]["user"] = {{"id", "peer"}, {"status", "AWAY"}};
  roster["participants"][2]["voiceState"]["screenShareIds"] = "not read";
  f.receive(message::VOICE_USER_JOINED, roster, f.lastId());
  check(f.session.phase() == SessionPhase::admitted, "An idle participant refused the admission");
  auto health = voice("peer", "peer:a");
  health["connectionHealth"] = "a future health";
  f.receive(message::VOICE_STATE_CHANGED, {{"voiceState", health}});
  auto arrival = Json{{"channelId", "afk"}, {"userId", "away"}, {"sessionId", "away:a"},
                      {"voiceState", voice("away", "away:a", "afk")}, {"user", {{"id", "away"}}}};
  arrival["voiceState"]["connectionHealth"] = "idle";
  f.receive(message::VOICE_USER_JOINED, arrival);
  check(f.count(SessionEventKind::failure) == refused, "Call health or a listed room's arrival was refused");

  // Signals for screens, or of kinds yet to come, are none of a voice client's business.
  const auto routed = f.count(SessionEventKind::rtcSignal);
  auto watch = offer();
  watch["signalType"] = "screen-watch";
  watch.erase("sdp");
  watch["streamId"] = "screen";
  f.receive(message::RTC_SIGNAL, watch);
  auto future = offer();
  future["signalType"] = "a future signal";
  f.receive(message::RTC_SIGNAL, future);
  auto screenAudio = offer();
  screenAudio["signalType"] = "screen-audio-meta";
  screenAudio.erase("sdp");
  screenAudio["streamId"] = "screen";
  f.receive(message::RTC_SIGNAL, screenAudio);
  check(f.count(SessionEventKind::failure) == refused && f.count(SessionEventKind::rtcSignal) == routed,
        "A signal this client does not use was reported or routed");
}

// Speak is granted or denied per room. Denied, the microphone stays closed
// whatever the user's own choice, and the denial leaves with the call.
void speakPermissionFollowsTheRoom() {
  Fixture f;
  f.auth();
  f.session.join("room", f.now);
  auto denied = admission(false);
  denied["participants"][0]["voiceState"]["permissionMuted"] = true;
  f.receive(message::VOICE_USER_JOINED, denied, f.lastId());
  check(f.session.policy().permissionMuted && f.session.policy().suppressMicrophone(),
        "A room without Speak kept the microphone open");
  check(!f.session.policy().muted, "A denied permission is not the user's own mute");
  const auto published = std::find_if(f.events.rbegin(), f.events.rend(), [](const SessionEvent& event) {
    return event.kind == SessionEventKind::policyChanged;
  })->payload;
  check(published.at("permissionMuted") == true && published.at("suppressMicrophone") == true &&
        published.at("muted") == false, "The policy event hides why the microphone is closed");
  f.session.setMuted(false);
  check(f.session.policy().suppressMicrophone(), "Unmuting overrode a denied Speak permission");

  auto granted = voice();
  granted["permissionMuted"] = false;
  f.receive(message::VOICE_STATE_CHANGED, {{"voiceState", granted}});
  check(!f.session.policy().suppressMicrophone(), "Granting Speak kept the microphone closed");
  auto again = voice();
  again["permissionMuted"] = true;
  f.receive(message::VOICE_STATE_CHANGED, {{"voiceState", again}});
  check(f.session.policy().permissionMuted, "Denying Speak again was ignored");

  const auto before = f.events.size();
  f.session.leave();
  check(!f.session.policy().permissionMuted && !f.session.policy().suppressMicrophone(),
        "The denial outlived the room");
  check(f.events.size() >= before + 2 && f.events.back().kind == SessionEventKind::policyChanged &&
        f.events.at(f.events.size() - 2).kind == SessionEventKind::teardown,
        "The lifted denial must be published after the call is torn down");

  // Servers from before the permission existed never send it: nothing is denied.
  f.session.join("room", f.now);
  f.receive(message::VOICE_USER_JOINED, admission(false), f.lastId());
  check(!f.session.policy().permissionMuted, "An absent permission was read as a denial");
  auto malformed = voice();
  malformed["permissionMuted"] = "yes";
  const auto failures = f.count(SessionEventKind::failure);
  f.receive(message::VOICE_STATE_CHANGED, {{"voiceState", malformed}});
  check(f.count(SessionEventKind::failure) == failures + 1 && !f.session.policy().permissionMuted,
        "A malformed permission was guessed instead of refused");
}

// The server has already moved the membership: the call follows with a join
// alone. A leave would name the old room, and one crossing a second move inside
// the same round trip took the client out of the call it had just been moved to.
void movesFollowWithoutLeaving() {
  Fixture f;
  f.auth();
  f.receive(message::CHANNEL_CREATED, {{"channel", room("third")}});
  f.join(false);
  const auto joins = f.sentCount(message::VOICE_JOIN);
  f.receive(message::ADMIN_MOVE_USER, {{"targetSessionId", "self:device"}, {"channelId", "other"}});
  check(f.sentCount(message::VOICE_LEAVE) == 0, "Following a move named the old room");
  check(f.session.phase() == SessionPhase::joining && f.session.desiredChannel() == "other" &&
        f.sentCount(message::VOICE_JOIN) == joins + 1 && f.sent.back()["payload"]["channelId"] == "other",
        "The move was not followed with a join");
  const auto first = f.lastId();
  f.receive(message::ADMIN_MOVE_USER, {{"targetSessionId", "self:device"}, {"channelId", "third"}});
  check(f.sentCount(message::VOICE_LEAVE) == 0 && f.sentCount(message::VOICE_JOIN) == joins + 2 &&
        f.session.desiredChannel() == "third", "A second move was not followed with a join alone");
  const auto second = f.lastId();
  f.receive(message::ADMIN_MOVE_USER, {{"targetSessionId", "self:device"}, {"channelId", "third"}});
  check(f.sentCount(message::VOICE_JOIN) == joins + 2, "A repeated move asked for the same room twice");

  // The room of the replaced join is no longer the client's to see.
  const auto failures = f.count(SessionEventKind::failure);
  f.receive(message::SERVER_ERROR, {{"code", std::string(monky::protocol::error::CHANNEL_NOT_FOUND)},
                                    {"message", "Canal não encontrado"}}, first);
  check(f.count(SessionEventKind::failure) == failures && f.session.phase() == SessionPhase::joining,
        "The refused join that a second move replaced ended or reported the move");
  f.receive(message::VOICE_USER_LEFT, departure());
  f.receive(message::VOICE_USER_JOINED, {{"channelId", "third"}, {"userId", "self"}, {"sessionId", "self:device"},
                                         {"voiceState", voice("self", "self:device", "third")}}, "administrator");
  check(f.session.phase() == SessionPhase::joining, "The move's own announcements disturbed the admission");
  f.receive(message::VOICE_USER_JOINED, admissionIn("third"), second);
  check(f.session.phase() == SessionPhase::admitted && f.session.admission()->channelId == "third",
        "The followed move did not admit the call");
  check(f.sentCount(message::VOICE_LEAVE) == 0, "Two moves sent a leave");
}

// In rooms the client sees, the join a second move replaced is admitted all
// the same, and takes the membership out of the last room before the second
// join lands. The client hears of that departure first; the second join's own
// answer decides, so its refusal leaves and the server is left with no member.
void crossedMovesWaitForTheirJoin() {
  const auto crossMoves = [](Fixture& f) {
    f.auth();
    f.receive(message::CHANNEL_CREATED, {{"channel", room("third")}});
    f.join(false);
    f.receive(message::ADMIN_MOVE_USER, {{"targetSessionId", "self:device"}, {"channelId", "other"}});
    const auto replaced = f.lastId();
    f.receive(message::ADMIN_MOVE_USER, {{"targetSessionId", "self:device"}, {"channelId", "third"}});
    const auto following = f.lastId();
    auto left = departure();
    left["channelId"] = "third";
    f.receive(message::VOICE_USER_LEFT, left);
    f.receive(message::VOICE_USER_JOINED, admissionIn("other"), replaced);
    return following;
  };
  Fixture f;
  const auto following = crossMoves(f);
  check(f.session.phase() == SessionPhase::joining && f.session.desiredChannel() == "third",
        "The departure the replaced join caused ended the move it crossed");
  auto left = departure();
  left["channelId"] = "other";
  f.receive(message::VOICE_USER_LEFT, left);
  f.receive(message::VOICE_USER_JOINED, admissionIn("third"), following);
  check(f.session.phase() == SessionPhase::admitted && f.session.admission()->channelId == "third",
        "Crossed moves left the server with a member the client no longer calls from");
  check(f.sentCount(message::VOICE_LEAVE) == 0, "Following crossed moves sent a leave");

  Fixture refused;
  const auto refusedJoin = crossMoves(refused);
  refused.receive(message::SERVER_ERROR, {{"code", std::string(monky::protocol::error::CHANNEL_NOT_FOUND)},
                                          {"message", "Canal não encontrado"}}, refusedJoin);
  check(refused.sentCount(message::VOICE_LEAVE) == 1 && refused.session.phase() == SessionPhase::ready &&
        !refused.session.desiredChannel(), "A refused join kept the membership the replaced one was given");

  // A room the client saw only from inside is withdrawn once the replaced join
  // takes it out, and that can come first: the leave still has to go out.
  Fixture withdrawn;
  crossMoves(withdrawn);
  withdrawn.receive(message::CHANNEL_DELETED, {{"channelId", "third"}});
  check(withdrawn.sentCount(message::VOICE_LEAVE) == 1 && withdrawn.session.phase() == SessionPhase::ready &&
        !withdrawn.session.desiredChannel(), "A withdrawn room kept the membership the replaced join was given");

  // Once the call is up, its own departure still ends it.
  f.receive(message::VOICE_USER_LEFT, departure());
  check(f.session.phase() == SessionPhase::admitted, "A departure from another room ended the call");
  left["channelId"] = "third";
  f.receive(message::VOICE_USER_LEFT, left);
  check(!f.session.admission() && !f.session.desiredChannel(), "The admitted call outlived its own departure");
}

// The server admits a join without looking for a kick it crossed, so a join the
// client gave up on can still be given a membership. With nothing newer of its
// own, the client leaves; a leave ends any room, so a pending join stops it
// (crossedMovesWaitForTheirJoin answers a replaced join with none sent).
void admittedRetiredJoinsLeave() {
  Fixture f;
  f.auth();
  f.join(false);
  f.receive(message::ADMIN_MOVE_USER, {{"targetSessionId", "self:device"}, {"channelId", "other"}});
  const auto following = f.lastId();
  f.receive(message::ADMIN_KICK_VOICE, {{"targetSessionId", "self:device"}});
  check(f.sentCount(message::VOICE_LEAVE) == 0 && !f.session.desiredChannel(), "The kick itself sent a leave");
  f.receive(message::VOICE_USER_JOINED, admissionIn("other"), following);
  check(f.sentCount(message::VOICE_LEAVE) == 1 && f.sent.back()["payload"]["channelId"] == "other" &&
        f.session.phase() == SessionPhase::ready && !f.session.admission(),
        "A kick crossing a join left the server holding the membership the join was given");
  f.receive(message::VOICE_USER_JOINED, admissionIn("other"), following);
  check(f.sentCount(message::VOICE_LEAVE) == 1, "One admitted join was left twice");

  // A newer intention owns whatever the server holds: it is not left.
  Fixture rejoined;
  rejoined.auth();
  rejoined.join(false);
  rejoined.receive(message::ADMIN_MOVE_USER, {{"targetSessionId", "self:device"}, {"channelId", "other"}});
  const auto crossed = rejoined.lastId();
  rejoined.receive(message::ADMIN_KICK_VOICE, {{"targetSessionId", "self:device"}});
  rejoined.session.join("room", rejoined.now);
  rejoined.receive(message::VOICE_USER_JOINED, admissionIn("other"), crossed);
  check(rejoined.sentCount(message::VOICE_LEAVE) == 0 && rejoined.session.phase() == SessionPhase::joining,
        "A crossed join was left while a newer one was on its way");
}

// Leaving and joining the same room again inside one round trip: the departure
// of the stay that ended reaches the client while the new join waits for its
// answer. It must not end that join; the answer decides, and a refusal leaves.
void rejoinsOutlastTheirOwnDeparture() {
  Fixture f;
  f.auth();
  f.join(false);
  f.session.leave();
  f.session.join("room", f.now);
  const auto rejoin = f.lastId();
  f.receive(message::VOICE_USER_LEFT, departure());
  check(f.session.phase() == SessionPhase::joining && f.session.desiredChannel() == "room",
        "The departure of the stay that ended cancelled the new join");
  f.receive(message::VOICE_USER_JOINED, admission(false), rejoin);
  check(f.session.phase() == SessionPhase::admitted && f.session.admission()->channelId == "room" &&
        f.sentCount(message::VOICE_LEAVE) == 1, "Leaving and joining the same room did not end inside it");

  Fixture refused;
  refused.auth();
  refused.join(false);
  refused.session.leave();
  refused.session.join("room", refused.now);
  const auto refusedJoin = refused.lastId();
  refused.receive(message::VOICE_USER_LEFT, departure());
  refused.receive(message::SERVER_ERROR, {{"code", std::string(monky::protocol::error::CHANNEL_NOT_FOUND)},
                                          {"message", "Canal não encontrado"}}, refusedJoin);
  check(refused.sentCount(message::VOICE_LEAVE) == 2 && refused.session.phase() == SessionPhase::ready &&
        !refused.session.desiredChannel(), "A refused rejoin did not leave");
}

// The transport drops what this client never reads before it is queued. Only a
// top-level type that was read, and is none of this client's, decides that.
void unreadFramesAreDroppedUnparsed() {
  using monky::light::reader::discardable;
  const std::string clip(4 * 1024 * 1024, 'A');
  check(discardable(R"({"type":"SOUNDBOARD_PLAYED","payload":{"audioBase64":")" + clip + R"("}})", false),
        "A soundboard broadcast would take room in the queue");
  check(discardable(R"({"payload":{"audioBase64":")" + clip + R"("},"type":"SOUNDBOARD_PLAYED"})", false),
        "A type after a large payload was not found");
  check(discardable(R"({"payload":{"type":"VOICE_STATE_CHANGED"},"type":"CHAT_MESSAGE_CREATED"})", false),
        "A nested type was taken for the frame's");
  check(!discardable(R"({"payload":{"type":"CHAT_MESSAGE_CREATED"},"type":"VOICE_STATE_CHANGED"})", false),
        "A relevant frame was dropped for a nested type");
  check(!discardable(R"({"type":"PONG","payload":{"timestamp":1}})", false), "A heartbeat answer was dropped");
  check(discardable(R"({"type":"CHAT_MESSAGE","payload":{}})", false), "Chat nobody reads must be dropped unparsed");
  check(!discardable(R"({"type":"CHAT_MESSAGE","payload":{}})", true), "Watched chat must reach the session");
  // Without a readable type a frame goes on, to be reported as malformed.
  for (const auto* frame : {"{", "[]", "42", "not json", R"({"payload":{}})", R"({"type":7})",
                            R"({"type":{"name":"SOUNDBOARD_PLAYED"}})", R"({"type":["SOUNDBOARD_PLAYED"]})"})
    check(!discardable(frame, false), "A frame without a readable type was dropped instead of reported");
}

// server-key-auth (#821): the Light follows the desktop app's rule for the server's identity key.
Json chatPayload(std::string id, std::string content = "oi", std::string channel = "text") {
  return {{"id", std::move(id)}, {"channelId", std::move(channel)}, {"userId", "u2"}, {"userNickname", "Ana"},
          {"content", std::move(content)}, {"createdAt", 1000}, {"reactions", Json::array()}};
}

void chatIsReadOnDemandAndOutlivesCalls() {
  Fixture f;
  f.auth();
  f.receive(message::CHAT_MESSAGE, chatPayload("m0"));
  check(f.count(SessionEventKind::chatMessage) == 0, "Chat was read while nobody watches it");
  std::vector<RpcResult> results;
  auto callback = [&](RpcResult result) { results.push_back(std::move(result)); };
  f.join();
  f.session.loadChatHistory("text", 5000, 20, callback, f.now);
  check(f.sent.back().at("type") == std::string(message::CHAT_LOAD_HISTORY) &&
            f.sent.back().at("payload").at("beforeTimestamp") == 5000 && f.sent.back().at("payload").at("limit") == 20,
        "History must ask for one page before the given time");
  const auto history = f.lastId();
  f.session.leave();
  check(results.empty(), "Leaving the call cancelled a chat request");
  auto deleted = chatPayload("m1", "segredo");
  deleted["deletedAt"] = 2000;
  deleted["attachments"] = Json::array({{{"originalName", "foto.png"}}});
  f.receive(message::CHAT_HISTORY, {{"channelId", "text"}, {"messages", Json::array({chatPayload("m1a"), deleted})}},
            history);
  check(results.size() == 1 && !results[0].failure, "The history answer was not delivered");
  const auto& messages = results[0].payload.at("messages");
  check(messages.size() == 2 && messages[0].at("author") == "Ana" && !messages[0].contains("reactions"),
        "History messages must be reduced to what a text interface shows");
  check(messages[1].at("content") == "" && !messages[1].contains("attachments") && messages[1].at("deletedAt") == 2000,
        "A deleted message keeps its row without its text or files");

  f.receive(message::CHAT_MESSAGE, chatPayload("m2"));
  check(f.count(SessionEventKind::chatMessage) == 1, "A watched chat must report new messages");
  f.receive(message::CHAT_MESSAGE_UPDATED, {{"message", chatPayload("m2", "editado")}});
  check(f.count(SessionEventKind::chatMessage) == 2 && f.events.back().type == message::CHAT_MESSAGE_UPDATED &&
            f.events.back().payload.at("content") == "editado",
        "An edit must be reported as an update");

  f.session.sendChat("text", "ol\xc3\xa1", callback, f.now);
  const auto sent = f.lastId();
  check(f.sent.back().at("payload").at("clientMessageId") == sent, "A message must carry its delivery ID");
  f.receive(message::CHAT_MESSAGE, chatPayload("m3", "ol\xc3\xa1"), sent);
  check(results.size() == 2 && results[1].payload.at("message").at("id") == "m3",
        "The stored message must answer the send");
  check(f.count(SessionEventKind::chatMessage) == 3, "Our own message must also reach the interface once");

  f.session.sendChat("text", std::string(10, 'x'), callback, f.now);
  const auto quiet = f.count(SessionEventKind::failure);
  f.receive(message::SERVER_ERROR,
            {{"code", std::string(monky::protocol::error::MESSAGE_TOO_LONG)}, {"message", "Too long"}}, f.lastId());
  check(results.size() == 3 && results[2].failure && results[2].failure->code == monky::protocol::error::MESSAGE_TOO_LONG,
        "A refused message must fail only its own send");
  check(f.count(SessionEventKind::failure) == quiet, "A refused message is not a session failure");

  f.session.watchChat(false);
  f.receive(message::CHAT_MESSAGE, chatPayload("m4"));
  check(f.count(SessionEventKind::chatMessage) == 3, "Chat must stop being read when closed");

  f.session.sendChat("text", "", callback, f.now);
  check(results.size() == 4 && results[3].failure && results[3].failure->kind == FailureKind::invalidState,
        "An empty message must be refused locally");
  f.session.loadChatHistory("text", std::nullopt, 10, callback, f.now);
  f.session.disconnected(f.session.connection(), f.now);
  check(results.size() == 5 && results[4].failure && results[4].failure->kind == FailureKind::disconnected,
        "A lost connection must fail pending chat requests");
}

void serverKeyBinding() {
  const auto key = [](char digit) { return "302a300506032b6570032100" + std::string(64, digit); };
  const auto challenge = [](std::string serverKey, std::string signature = std::string(128, 'c')) {
    return Json{{"nonce", std::string(64, '1')}, {"serverKey", std::move(serverKey)},
                {"serverSignature", std::move(signature)}};
  };
  const auto refusal = [](const Fixture& f) {
    for (auto event = f.events.rbegin(); event != f.events.rend(); ++event)
      if (event->kind == SessionEventKind::failure && event->failure) return event->failure->code;
    return std::string();
  };
  const auto pinned = [](std::optional<std::string> serverKey, std::vector<std::string> elsewhere = {}) {
    auto who = Fixture::identity();
    who.serverKey = std::move(serverKey);
    who.keysPinnedElsewhere = std::move(elsewhere);
    return who;
  };

  {
    // A server seen for the first time: the explicit offer asks for the feature, and the key it proves is pinned.
    Fixture f;
    f.open();
    const auto& offer = f.sent.front().at("payload").at("protocolOffer");
    const auto& features = offer.at("features");
    check(offer.at("minimumVersion") == monky::protocol::MIN_CLIENT_VERSION &&
              std::find(features.begin(), features.end(), "server-key-auth") != features.end(),
          "The Light did not ask for server-key-auth explicitly");
    const auto id = f.lastId();
    auto upper = key('a');
    std::transform(upper.begin(), upper.end(), upper.begin(), [](unsigned char c) {
      return static_cast<char>(std::toupper(c));
    });
    f.receive(message::AUTH_CHALLENGE, challenge(upper), id);
    check(f.signedCount == 1 && f.signedProof && f.signedProof->key == key('a'),
          "The signature was not bound to the presented key");
    f.receive(message::AUTH_SUCCESS, authenticated(), id);
    check(f.session.authentication() && f.session.authentication()->serverKey == key('a'),
          "The bound key was not reported for pinning");
  }
  {
    // A server that never presented a key keeps the bare nonce.
    Fixture f;
    f.auth();
    check(f.signedCount == 1 && !f.signedProof && !f.session.authentication()->serverKey,
          "A server without a key must keep the bare nonce");
  }
  for (const auto& [who, presented, code] : std::vector<std::tuple<ProtocolSession::Identity, Json, std::string>>{
           {pinned(key('a')), Json{{"nonce", std::string(64, '1')}}, "SERVER_KEY_MISSING"},
           {pinned(key('a')), challenge(key('b')), "SERVER_KEY_CHANGED"},
           {pinned(std::nullopt, {key('a')}), challenge(key('a')), "SERVER_KEY_OF_OTHER_SERVER"},
       }) {
    Fixture f(ProtocolSession::defaultMaxIncomingMessageBytes, who);
    f.open();
    f.receive(message::AUTH_CHALLENGE, presented, f.lastId());
    check(f.signedCount == 0 && f.sentCount(message::AUTH_CHALLENGE_RESPONSE) == 0, "A refused key was signed for");
    check(refusal(f) == code, "The refusal was not named");
    check(f.session.phase() == SessionPhase::stopped, "A refused key must not be retried");
  }
  {
    // The pinned key, presented with a proof that does not verify: nothing is sent.
    Fixture f(ProtocolSession::defaultMaxIncomingMessageBytes, pinned(key('a')));
    f.open();
    f.receive(message::AUTH_CHALLENGE, challenge(key('a'), std::string(128, '0')), f.lastId());
    check(f.sentCount(message::AUTH_CHALLENGE_RESPONSE) == 0 && refusal(f) == "SERVER_KEY_INVALID",
          "An unproven key must not be signed for");
  }
  {
    // The pinned key, proven: signed, and incomplete proofs are malformed.
    Fixture f(ProtocolSession::defaultMaxIncomingMessageBytes, pinned(key('a')));
    f.open();
    const auto id = f.lastId();
    f.receive(message::AUTH_CHALLENGE, Json{{"nonce", std::string(64, '1')}, {"serverKey", key('a')}}, id);
    check(f.signedCount == 0 && f.count(SessionEventKind::failure) == 1, "An incomplete proof was accepted");
    f.receive(message::AUTH_CHALLENGE, challenge(key('a')), id);
    check(f.signedCount == 1 && f.sentCount(message::AUTH_CHALLENGE_RESPONSE) == 1, "The pinned key was refused");
  }
  const auto invited = [&](std::optional<std::string> serverKey, std::vector<std::string> elsewhere, std::string invitation) {
    auto who = pinned(std::move(serverKey), std::move(elsewhere));
    who.invitedServerKey = std::move(invitation);
    return who;
  };
  {
    // An invitation naming the new key unblocks a server whose key changed, and is spent once it binds.
    Fixture f(ProtocolSession::defaultMaxIncomingMessageBytes, invited(key('a'), {}, key('b')));
    f.open();
    const auto id = f.lastId();
    f.receive(message::AUTH_CHALLENGE, challenge(key('b')), id);
    check(f.signedProof && f.signedProof->key == key('b'), "The invited key was not signed for");
    f.receive(message::AUTH_SUCCESS, authenticated(), id);
    check(f.session.authentication()->serverKey == key('b'), "The invited key was not reported for pinning");
  }
  for (const auto& [who, presented, code] : std::vector<std::tuple<ProtocolSession::Identity, Json, std::string>>{
           // The invitation names the new key: the old one is now the one refused.
           {invited(key('a'), {}, key('b')), challenge(key('a')), "SERVER_KEY_CHANGED"},
           {invited(std::nullopt, {}, key('b')), Json{{"nonce", std::string(64, '1')}}, "SERVER_KEY_MISSING"},
           // An invitation never vouches for another server's key.
           {invited(std::nullopt, {key('c')}, key('c')), challenge(key('c')), "SERVER_KEY_OF_OTHER_SERVER"},
           {invited(key('a'), {key('c')}, key('c')), challenge(key('c')), "SERVER_KEY_OF_OTHER_SERVER"},
       }) {
    Fixture f(ProtocolSession::defaultMaxIncomingMessageBytes, who);
    f.open();
    f.receive(message::AUTH_CHALLENGE, presented, f.lastId());
    check(f.signedCount == 0 && refusal(f) == code, "An invitation bypassed the server key rule");
  }
}
// Whoever is in the other rooms is listed too, without joining any of them.
void everyVisibleRoomIsListed() {
  Fixture f;
  const auto find = [&](const std::string& session) -> std::optional<Json> {
    for (const auto& value : f.session.occupants()) if (value.at("sessionId") == session) return value;
    return std::nullopt;
  };
  f.open();
  const auto id = f.lastId();
  auto payload = authenticated();
  payload["server"]["members"].push_back({{"id", "ana"}, {"nickname", "Ana"}});
  payload["server"]["voiceStates"] = {{"ana:a", voice("ana", "ana:a", "other")}, {"broken", "not read"}};
  f.receive(message::AUTH_CHALLENGE, {{"nonce", std::string(64, '1')}}, id);
  f.receive(message::AUTH_SUCCESS, payload, id);
  check(f.session.occupants().size() == 1 && find("ana:a")->at("name") == "Ana" && find("ana:a")->at("channelId") == "other",
        "The people found at sign-in are missing");
  check(f.count(SessionEventKind::occupancyChanged) == 0, "The sign-in already carries them");

  const auto arrive = [&](const std::string& user, const std::string& session, const std::string& channel) {
    f.receive(message::VOICE_USER_JOINED, {{"channelId", channel}, {"userId", user}, {"sessionId", session},
        {"voiceState", voice(user, session, channel)}, {"user", {{"id", user}, {"nickname", "Bia"}}}});
  };
  arrive("bia", "bia:a", "room");
  check(f.count(SessionEventKind::occupancyChanged) == 1 && find("bia:a")->at("name") == "Bia", "An arrival was missed");
  check(f.count(SessionEventKind::peerJoined) == 0, "An arrival outside a call reached the media");
  auto state = voice("bia", "bia:a");
  state["isCameraOn"] = true;
  f.receive(message::VOICE_STATE_CHANGED, {{"voiceState", state}});
  check(f.count(SessionEventKind::occupancyChanged) == 1, "A camera is not listed and must not wake an interface");
  state["serverMuted"] = true;
  f.receive(message::VOICE_STATE_CHANGED, {{"voiceState", state}});
  check(f.count(SessionEventKind::occupancyChanged) == 2 && find("bia:a")->at("muted") == true, "A mute was missed");
  f.receive(message::VOICE_STATE_CHANGED, {{"voiceState", voice("ghost", "ghost:a")}});
  check(!find("ghost:a"), "A state that crossed a departure listed a ghost");

  // A move may be told as an arrival before the departure from the old room.
  arrive("bia", "bia:a", "other");
  f.receive(message::VOICE_USER_LEFT, {{"channelId", "room"}, {"userId", "bia"}, {"sessionId", "bia:a"}});
  check(find("bia:a")->at("channelId") == "other", "A late departure removed someone who moved");

  // The own admission brings the room as it is now.
  arrive("old", "old:a", "room");
  f.join();
  check(!find("old:a") && find("self:device") && find("peer:b") && find("ana:a"),
        "The admission must replace its room and only that one");
  f.receive(message::VOICE_USER_LEFT, {{"channelId", "other"}, {"userId", "ana"}, {"sessionId", "ana:a"}});
  check(!find("ana:a"), "A departure from another room was missed");
  check(f.count(SessionEventKind::failure) == 0, "Listing the rooms reported a failure");
}
} // namespace

int main() {
  try {
    authenticationAndMalformedFrames();
    authoritativeAdmissionAndRouting();
    policyAndRestrictions();
    rpcCorrelationAndCancellation();
    deadlinesAndReconnect();
    kicksAndLogout();
    topologyTransitions();
    adversarialLifecycleEdges();
    channelListAnnouncements();
    synchronousReentrancy();
    toleratesServerGrowth();
    speakPermissionFollowsTheRoom();
    movesFollowWithoutLeaving();
    crossedMovesWaitForTheirJoin();
    admittedRetiredJoinsLeave();
    rejoinsOutlastTheirOwnDeparture();
    unreadFramesAreDroppedUnparsed();
    chatIsReadOnDemandAndOutlivesCalls();
    serverKeyBinding();
    everyVisibleRoomIsListed();
    std::cout << "Protocol session: 19 focused native test groups passed\n";
    return 0;
  } catch (const std::exception& error) {
    std::cerr << "Protocol session test failure: " << error.what() << '\n';
    return 1;
  }
}
