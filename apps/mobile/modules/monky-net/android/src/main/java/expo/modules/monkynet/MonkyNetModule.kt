package expo.modules.monkynet

import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.net.InetAddress
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Request

/** Reads pages for link previews: the addresses are checked in TypeScript, and the connection uses only those. */
class MonkyNetModule : Module() {
  private val client by lazy {
    OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).build()
  }

  override fun definition() = ModuleDefinition {
    Name("MonkyNet")

    AsyncFunction("resolve") Coroutine { host: String ->
      withContext(Dispatchers.IO) { InetAddress.getAllByName(host).mapNotNull { it.hostAddress } }
    }

    AsyncFunction("read") Coroutine { url: String, addresses: List<String>, contentType: String, maxBytes: Int, timeoutMs: Int, userAgent: String ->
      withContext(Dispatchers.IO) { read(url, addresses, contentType, maxBytes, timeoutMs, userAgent) }
    }
  }

  private fun read(
    url: String, addresses: List<String>, contentType: String, maxBytes: Int, timeoutMs: Int, userAgent: String,
  ): Map<String, Any?> {
    val pinned = client.newBuilder()
      .callTimeout(timeoutMs.toLong(), TimeUnit.MILLISECONDS)
      // IP literals: no lookup happens here, so the name cannot answer something else the second time.
      .dns(object : Dns {
        override fun lookup(hostname: String): List<InetAddress> = addresses.map { InetAddress.getByName(it) }
      })
      .build()
    val request = Request.Builder().url(url).header("Accept", "text/html,application/xhtml+xml,application/json")
      .header("User-Agent", userAgent).build()
    pinned.newCall(request).execute().use { response ->
      val type = response.header("Content-Type").orEmpty().lowercase()
      val body = response.body
      val text = if (response.code == 200 && type.contains(contentType) && body != null) {
        val source = body.source()
        source.request(maxBytes.toLong())
        source.buffer.readUtf8(minOf(source.buffer.size, maxBytes.toLong()))
      } else ""
      return mapOf("status" to response.code, "location" to response.header("Location"), "contentType" to type, "body" to text)
    }
  }
}
