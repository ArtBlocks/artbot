import * as dotenv from 'dotenv'
dotenv.config()
import {
  Client,
  Events,
  GatewayIntentBits,
  Options,
  Status,
  User,
} from 'discord.js'
import * as dns from 'dns'
import * as https from 'https'
const express = require('express')
const bodyParser = require('body-parser')
import { ProjectConfig } from './ProjectConfig/projectConfig'
export let STUDIO_CONTRACTS: string[] = []
export let ENGINE_CONTRACTS: string[] = []
export let ARTIST_TWITTER_HANDLES: Map<string, string> = new Map()
export const projectConfig = new ProjectConfig()

import { ArtIndexerBot } from './Classes/ArtIndexerBot'
import { MintBot } from './Classes/MintBot'

import {
  getArtBlocksXBMProjects,
  getArtBlocksXPaceProjects,
  getEngineContracts,
  getEngineProjects,
  getStudioContracts,
  getArtistsTwitterHandles,
} from './Data/queryGraphQL'
import { TriviaBot } from './Classes/TriviaBot'
import { ScheduleBot } from './Classes/SchedulerBot'
import { verifyTwitter } from './Utils/twitterUtils'
import { TwitterBot } from './Classes/TwitterBot'

import { OpenSeaStreamClient } from '@opensea/stream-js'
import { WebSocket } from 'ws'
import { LocalStorage } from 'node-localstorage'
import { OpenSeaListBot } from './Classes/APIBots/OpenSeaListBot'
import { OpenSeaSaleBot } from './Classes/APIBots/OpenSeaSaleBot'
import { OpenSeaEventsPollBot } from './Classes/APIBots/OpenSeaEventsPollBot'
import { GondiListPollBot } from './Classes/APIBots/GondiListPollBot'
import {
  waitForStudioContracts,
  waitForEngineContracts,
} from './Classes/APIBots/utils'

import { smartBotResponse } from './Utils/smartBotResponse'
import { logContext } from './Utils/logger'
import { randomUUID } from 'crypto'
import { logger } from './logger'
import {
  reportDestinationDown,
  reportDestinationUp,
} from './Utils/destinationHealth'

// Misc. server configuration info.
const DISCORD_TOKEN = process.env.DISCORD_TOKEN
const PORT = process.env.PORT || 3001

export const CORE_CONTRACTS: {
  [id: string]: string
} = require('./ProjectConfig/coreContracts.json')
export const EXPLORATIONS_CONTRACTS: {
  [id: string]: string
} = require('./ProjectConfig/explorationsContracts.json')
export const COLLAB_CONTRACTS: {
  [id: string]: string
} = require('./ProjectConfig/collaborationContracts.json')
getStudioContracts().then((contracts) => {
  STUDIO_CONTRACTS = contracts ?? []
})
getEngineContracts().then((contracts) => {
  ENGINE_CONTRACTS = contracts ?? []
})
getArtistsTwitterHandles().then((handles) => {
  ARTIST_TWITTER_HANDLES = handles
})

export const artIndexerBot = new ArtIndexerBot()
const pbabIndexerBot = new ArtIndexerBot(getEngineProjects)
const abXpaceIndexerBot = new ArtIndexerBot(getArtBlocksXPaceProjects)
const abXbmIndexerBot = new ArtIndexerBot(getArtBlocksXBMProjects)

// Factory Channel
const CHANNEL_FACTORY = projectConfig.chIdByName['factory-projects']

// Block Talk
export const CHANNEL_BLOCK_TALK = projectConfig.chIdByName['block-talk']

// PBAB Chat
const CHANNEL_ENGINE_CHAT = projectConfig.chIdByName['engine-chat']

// AB x Pace
const CHANNEL_AB_X_PACE = projectConfig.chIdByName['art-blocks-x-pace']
const CHANNEL_AB_X_BM = projectConfig.chIdByName['art-blocks-x-bright-moments']

// AB Art Chat
const CHANNEL_ART_CHAT = projectConfig.chIdByName['ab-art-chat']

const CHANNEL_ARTBOT_TESTING = projectConfig.chIdByName['artbot-test-channel']

// Note: Please set PRODUCTION_MODE to true if testing locally
const PRODUCTION_MODE =
  process.env.PRODUCTION_MODE &&
  process.env.PRODUCTION_MODE.toLowerCase() === 'true'

logger.info({ PRODUCTION_MODE }, 'PRODUCTION_MODE')

// App setup.
const app = express()

app.use(bodyParser.json())

app.post(
  '/update',
  function (
    req: { body: unknown },
    res: {
      setHeader: (key: string, value: string) => void
      json: (data: unknown) => void
    }
  ) {
    logger.info({ body: req.body }, 'received update with body')

    res.setHeader('Content-Type', 'application/json')
    res.json({
      success: true,
    })
  }
)

app.get(
  '/update',
  function (
    req: { body: unknown },
    res: {
      setHeader: (key: string, value: string) => void
      json: (data: unknown) => void
    }
  ) {
    logger.info({ body: req.body }, 'received get with body')

    res.setHeader('Content-Type', 'application/json')
    res.json({
      success: true,
    })
  }
)

// Hasura event trigger payload format (tokens_metadata_image_id_update)
type MintEventPayload = {
  event: {
    data: {
      new: {
        chain_id: number
        contract_address: string
        owner_address: string
        project_name: string
        project_id: string
        token_id: string
        invocation: number
        minted_at: string
      }
    }
  }
}

app.post(
  '/new-mint',
  function (
    req: {
      body: MintEventPayload
      headers: Record<string, string | undefined>
    },
    res: {
      setHeader: (key: string, value: string) => void
      json: (data: unknown) => void
      status: (code: number) => { json: (data: unknown) => void }
    }
  ) {
    const mintData = req.body.event.data.new

    if (req.headers.webhook_secret !== process.env.MINT_WEBHOOK_SECRET) {
      logger.warn('Invalid mint webhook secret')
      res.status(401).json({ status: 'unauthorized' })
      return
    }

    logContext({ requestId: randomUUID() }, () => {
      mintBot.addMint(
        mintData.contract_address,
        String(mintData.token_id),
        mintData.owner_address,
        String(mintData.invocation),
        mintData.project_id,
        mintData.project_name,
        mintData.chain_id
      )
    })
    res.setHeader('Content-Type', 'application/json')
    res.json({
      success: true,
    })
  }
)

app.listen(PORT, '0.0.0.0', function () {
  logger.info({ PORT }, 'Server is listening on port')
})

app.get('/callback', (req: unknown, res: unknown) => {
  // Used for Twitter OAuth
  verifyTwitter(res, req)
})

// Store references to all bots that need cleanup
const botsToCleanup: { cleanup: () => void }[] = []

// Register ArtIndexerBot instances for cleanup on shutdown
botsToCleanup.push(
  artIndexerBot,
  pbabIndexerBot,
  abXpaceIndexerBot,
  abXbmIndexerBot
)

// Bot setup.
export const discordClient = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
  // Sweep stale messages/users; leave channel and emoji caches alone
  // (channel lookups and the `gmsquig` gm-reaction depend on them).
  sweepers: {
    ...Options.DefaultSweeperSettings,
    messages: {
      interval: 3600,
      lifetime: 1800,
    },
    users: {
      interval: 3600,
      filter: () => (user: User) => user.id !== user.client.user?.id,
    },
  },
})

logger.info('Discord client created')
logger.info({ PRODUCTION_MODE }, 'PRODUCTION_MODE')
logger.info({ discordTokenExists: !!DISCORD_TOKEN }, 'DISCORD_TOKEN exists')

let loginRetryCount = 0
let scheduleBotStarted = false
let discordDownTimer: NodeJS.Timeout | undefined

function clearDiscordDownTimer() {
  if (discordDownTimer) {
    clearTimeout(discordDownTimer)
    discordDownTimer = undefined
  }
}

/** Alert if Discord is still gone after a short reconnect window. */
function scheduleDiscordDownAlert(reason: string) {
  if (discordDownTimer) {
    return
  }
  discordDownTimer = setTimeout(() => {
    discordDownTimer = undefined
    if (!discordClient.isReady()) {
      reportDestinationDown('discord', reason)
    }
  }, 60_000)
}

/** Clear a down alert if the client is still connected after a noisy error. */
function scheduleDiscordRecoveryCheck() {
  setTimeout(() => {
    if (discordClient.isReady()) {
      clearDiscordDownTimer()
      reportDestinationUp('discord')
    }
  }, 60_000)
}

function startScheduleBot() {
  if (scheduleBotStarted) {
    return
  }
  scheduleBotStarted = true
  const scheduleBot = new ScheduleBot(
    discordClient.channels.cache,
    projectConfig
  )
  botsToCleanup.push(scheduleBot)
}

/** Resolve a hostname via DNS and log the result for connectivity diagnostics. */
async function checkDnsResolution(hostname: string): Promise<void> {
  return new Promise((resolve) => {
    dns.lookup(hostname, (err, address, family) => {
      if (err) {
        logger.warn({ hostname, err }, 'DNS lookup failed for Discord host')
      } else {
        logger.info({ hostname, address, family }, 'DNS lookup succeeded')
      }
      resolve()
    })
  })
}

const DISCORD_GATEWAY_URL = 'https://discord.com/api/v10/gateway'
// Extended timeout to allow Discord.js to wait out rate-limit Retry-After delays.
// Render.com's shared IPs often get 429'd by Discord; Discord.js will back off
// internally but needs more than 30s to do so.
const DISCORD_LOGIN_TIMEOUT = 5 * 60 * 1000 // 5 minutes

/**
 * Make a GET request to the Discord gateway endpoint, read the Retry-After
 * header if rate-limited, and wait out the backoff before returning.
 * Returns true if the gateway is reachable (any non-429 response or no error).
 */
async function waitForDiscordGateway(): Promise<boolean> {
  return new Promise((resolve) => {
    const startMs = Date.now()
    const req = https.request(
      DISCORD_GATEWAY_URL,
      { method: 'GET', timeout: 15000 },
      (res) => {
        const latencyMs = Date.now() - startMs
        const retryAfterHeader = res.headers['retry-after']
        const retryAfterSec = retryAfterHeader
          ? parseFloat(String(retryAfterHeader))
          : null

        if (res.statusCode === 429) {
          const waitMs = retryAfterSec != null ? retryAfterSec * 1000 : 60_000
          logger.warn(
            {
              url: DISCORD_GATEWAY_URL,
              statusCode: 429,
              latencyMs,
              retryAfterSec,
              waitMs,
              waitHours: Math.round((waitMs / 3_600_000) * 10) / 10,
            },
            'Discord gateway rate-limited (429) — waiting before login attempt'
          )
          res.resume()
          setTimeout(() => resolve(false), waitMs)
        } else {
          logger.info(
            { url: DISCORD_GATEWAY_URL, statusCode: res.statusCode, latencyMs },
            'Discord gateway reachable'
          )
          res.resume()
          resolve(true)
        }
      }
    )
    req.on('error', (err) => {
      logger.warn(
        { url: DISCORD_GATEWAY_URL, latencyMs: Date.now() - startMs, err },
        'Discord gateway connectivity check failed'
      )
      resolve(true) // proceed anyway; the error may be transient
    })
    req.on('timeout', () => {
      logger.warn(
        { url: DISCORD_GATEWAY_URL },
        'Discord gateway connectivity check timed out'
      )
      req.destroy()
      resolve(true)
    })
    req.end()
  })
}

async function runPreLoginDiagnostics(): Promise<void> {
  logger.info(
    {
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      env: process.env.NODE_ENV,
      httpProxy: process.env.HTTP_PROXY ?? process.env.http_proxy ?? 'none',
      httpsProxy: process.env.HTTPS_PROXY ?? process.env.https_proxy ?? 'none',
    },
    'Pre-login environment info'
  )
  await checkDnsResolution('discord.com')
  await checkDnsResolution('gateway.discord.gg')
  // Wait out any active rate limit before handing off to Discord.js
  let gatewayReady = false
  while (!gatewayReady) {
    gatewayReady = await waitForDiscordGateway()
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Keeps trying Discord login in the background. A failed login does not
 * exit the process; OpenSea and Twitter keep running.
 */
async function maintainDiscordLogin(): Promise<void> {
  while (!discordClient.isReady()) {
    logger.info({ attempt: loginRetryCount + 1 }, 'Attempting Discord login')

    await runPreLoginDiagnostics()

    // Capture Discord.js internal debug output during the login window so we can
    // see exactly where the handshake stalls if it times out.
    const debugLogs: string[] = []
    const debugListener = (msg: string) => {
      debugLogs.push(msg)
      logger.debug({ discordInternalDebug: msg }, 'Discord.js debug')
    }
    discordClient.on('debug', debugListener)

    let timeoutHandle: NodeJS.Timeout | undefined

    try {
      const loginStartMs = Date.now()
      const loginPromise = discordClient.login(DISCORD_TOKEN)
      const timeoutPromise = new Promise((_, reject) => {
        timeoutHandle = setTimeout(() => {
          const elapsedMs = Date.now() - loginStartMs
          logger.error(
            {
              elapsedMs,
              wsStatus: discordClient.ws.status,
              wsStatusName: Status[discordClient.ws.status] ?? 'unknown',
              shardCount: discordClient.ws.shards.size,
              recentDebugLogs: debugLogs.slice(-20),
            },
            'Discord login timed out — WebSocket state at timeout'
          )
          reject(new Error('Discord login timed out'))
        }, DISCORD_LOGIN_TIMEOUT)
      })

      await Promise.race([loginPromise, timeoutPromise])
      clearTimeout(timeoutHandle)
      logger.info(
        { elapsedMs: Date.now() - loginStartMs },
        'Discord login attempt successful'
      )
      loginRetryCount = 0
      return
    } catch (error) {
      clearTimeout(timeoutHandle)
      const reason =
        error instanceof Error ? error.message : 'Discord login failed'
      reportDestinationDown('discord', reason, {
        err: error,
        attempt: loginRetryCount + 1,
      })

      loginRetryCount++
      // Exponential backoff: 5s, 10s, 20s, 40s, 80s, then stay at 80s.
      const backoffTime = Math.min(
        5000 * Math.pow(2, Math.min(loginRetryCount - 1, 4)),
        80000
      )
      logger.info(
        { attempt: loginRetryCount, backoffSeconds: backoffTime / 1000 },
        'Retrying Discord login attempt'
      )
      await sleep(backoffTime)
    } finally {
      discordClient.off('debug', debugListener)
    }
  }
}

discordClient.on('ready', () => {
  clearDiscordDownTimer()
  reportDestinationUp('discord')
  logger.info(
    {
      tag: discordClient.user?.tag,
      guildCount: discordClient.guilds.cache.size,
      channelCount: discordClient.channels.cache.size,
      blockTalkCached: discordClient.channels.cache.has(CHANNEL_BLOCK_TALK),
    },
    'Logged in to Discord'
  )
  if (PRODUCTION_MODE) {
    startScheduleBot()
  }
})

discordClient.on('error', (error) => {
  reportDestinationDown('discord', error.message, { err: error })
  scheduleDiscordRecoveryCheck()
})

discordClient.on('shardError', (error, shardId) => {
  reportDestinationDown('discord', error.message, { err: error, shardId })
  scheduleDiscordRecoveryCheck()
})

discordClient.on('shardDisconnect', (closeEvent, shardId) => {
  logger.warn(
    {
      shardId,
      code: closeEvent.code,
      reason: closeEvent.reason,
      wasClean: closeEvent.wasClean,
    },
    'Discord shard disconnected'
  )
  scheduleDiscordDownAlert(
    `Discord shard disconnected (code ${closeEvent.code})`
  )
})

discordClient.on('shardReconnecting', (shardId) => {
  logger.info({ shardId }, 'Discord shard reconnecting')
})

discordClient.on('disconnect', () => {
  logger.warn('Discord client disconnected')
  reportDestinationDown('discord', 'Discord client disconnected')
})

export const triviaBot = new TriviaBot(discordClient)

discordClient.on(Events.MessageCreate, async (msg) => {
  const msgAuthor = msg.author.username
  const msgContent = msg.content
  const msgContentLowercase = msgContent.toLowerCase()
  const channelID = msg.channel.id

  // If there is not a channel ID configured where the message was sent
  // short-circuit handling the message
  const channel = projectConfig.channels[channelID]
  if (!channel) {
    return
  }

  try {
    // Handle piece # requests.
    if (msgContent.startsWith('#')) {
      switch (channelID) {
        case CHANNEL_ENGINE_CHAT:
          await pbabIndexerBot.handleNumberMessage(msg)
          break
        case CHANNEL_AB_X_PACE:
          await abXpaceIndexerBot.handleNumberMessage(msg)
          break
        case CHANNEL_AB_X_BM:
          await abXbmIndexerBot.handleNumberMessage(msg)
          break
        case CHANNEL_BLOCK_TALK:
        case CHANNEL_FACTORY:
        case CHANNEL_ARTBOT_TESTING:
        case CHANNEL_ART_CHAT:
          await artIndexerBot.handleNumberMessage(msg)
          break
        // Fall-back - expect a project bot to handle
        default:
          await projectConfig.routeProjectNumberMsg(channelID, msg)
          break
      }
      return
    }
  } catch (e) {
    logger.error({ err: e }, 'Error handling number message')
  }
  // Handle special info questions that ArtBot knows how to answer.
  const artBotID = discordClient.user?.id ?? ''
  // TODO: refactor smartbotresponse to be less irritating / have fewer args
  smartBotResponse(
    msgContentLowercase,
    msgAuthor,
    artBotID,
    channelID,
    msg
  ).then((smartResponse) => {
    if (smartResponse !== null && smartResponse !== undefined) {
      if (typeof smartResponse === 'string') {
        msg.reply(smartResponse)
      } else {
        msg.reply({ embeds: [smartResponse] })
      }
    }
  })
})

// Only instantiate TwitterBot if TWITTER_ENABLED is true
const isTwitterEnabled = process.env.TWITTER_ENABLED?.toLowerCase() === 'true'
logger.info({ isTwitterEnabled }, 'Twitter functionality enabled')

const abTwitterBot = isTwitterEnabled
  ? new TwitterBot({
      appKey: process.env.AB_TWITTER_API_KEY ?? '',
      appSecret: process.env.AB_TWITTER_API_SECRET ?? '',
      accessToken: process.env.AB_TWITTER_OAUTH_TOKEN ?? '',
      accessSecret: process.env.AB_TWITTER_OAUTH_SECRET ?? '',
    })
  : undefined

if (!isTwitterEnabled) {
  logger.info('TwitterBot disabled via TWITTER_ENABLED environment variable')
}

export const mintBot = new MintBot(discordClient, abTwitterBot)

/**
 * OpenSea Stream integration with robust error handling and reconnection logic
 *
 * This implementation addresses the common 502 "Bad Gateway" errors from OpenSea's WebSocket stream API
 * by implementing:
 *
 * 1. **Automatic Reconnection**: Exponential backoff with jitter (5s → 10s → 20s → ... up to 5 minutes)
 * 2. **Error Detection**: Specific handling for 502 errors with contextual logging
 * 3. **Connection Monitoring**: Health checks every minute with connection stats
 * 4. **Graceful Degradation**: Falls back to API polling when max reconnections reached
 * 5. **Configuration**: Environment variables for customizing reconnection behavior
 * 6. **Resource Management**: Disconnect the previous Phoenix client before opening a new one
 *    (creating a new client without disconnect leaked sockets and `*` firehose listeners)
 *
 * Subscriptions stay on `*` (all collections) and are filtered by contract address. OpenSea
 * topics are collection slugs, which do not map 1:1 to Art Blocks/Engine/Studio contracts.
 *
 * Debug access: `getOpenSeaConnectionStats()` in Node.js console
 */

// WebSocket connection management
interface ConnectionState {
  isConnected: boolean
  reconnectAttempts: number
  lastError?: Error
  lastConnectTime?: number
}

const connectionState: ConnectionState = {
  isConnected: false,
  reconnectAttempts: 0,
}

// Configuration with environment variable overrides
const MAX_RECONNECT_ATTEMPTS = parseInt(
  process.env.OPENSEA_MAX_RECONNECT_ATTEMPTS || '10'
)
const INITIAL_RECONNECT_DELAY = parseInt(
  process.env.OPENSEA_INITIAL_RECONNECT_DELAY || '5000'
) // 5 seconds
const MAX_RECONNECT_DELAY = parseInt(
  process.env.OPENSEA_MAX_RECONNECT_DELAY || '300000'
) // 5 minutes
const CONNECTION_HEALTH_CHECK_INTERVAL = parseInt(
  process.env.OPENSEA_HEALTH_CHECK_INTERVAL || '60000'
) // 1 minute

let openseaStreamClient: OpenSeaStreamClient | undefined
let reconnectTimeout: NodeJS.Timeout | null = null
let healthCheckInterval: NodeJS.Timeout | null = null
/** Bumped on every replace/shutdown so stale clients cannot schedule reconnects. */
let streamClientGeneration = 0

// Calculate exponential backoff delay with jitter
function getReconnectDelay(attemptNumber: number): number {
  const exponentialDelay = Math.min(
    INITIAL_RECONNECT_DELAY * Math.pow(2, attemptNumber),
    MAX_RECONNECT_DELAY
  )
  // Add jitter (±25% randomization) to prevent thundering herd
  const jitter = exponentialDelay * 0.25 * (Math.random() * 2 - 1)
  return Math.max(1000, exponentialDelay + jitter)
}

function disconnectOpenSeaStreamClient() {
  const client = openseaStreamClient
  if (!client) {
    return
  }
  openseaStreamClient = undefined
  try {
    client.disconnect(() => {
      logger.info('OpenSea WebSocket disconnected')
    })
  } catch (error) {
    logger.error({ err: error }, 'Error disconnecting OpenSea WebSocket')
  }
}

/** Confirm the socket is live; only then reset the reconnect budget. */
function markOpenSeaConnected() {
  if (!connectionState.isConnected) {
    logger.info(
      { reconnectAttempts: connectionState.reconnectAttempts },
      'OpenSea WebSocket connection confirmed via stream event'
    )
  }
  connectionState.isConnected = true
  connectionState.reconnectAttempts = 0
  connectionState.lastConnectTime = Date.now()
}

// Initialize OpenSea Stream Client with error handling
function initializeOpenSeaStreamClient(): OpenSeaStreamClient {
  // Invalidate the previous client first so its onError cannot reconnect.
  streamClientGeneration += 1
  const generation = streamClientGeneration
  disconnectOpenSeaStreamClient()

  logger.info({ generation }, 'Initializing OpenSea Stream Client')

  const client = new OpenSeaStreamClient({
    token: process.env.OPENSEA_API_KEY ?? '',
    connectOptions: {
      transport: WebSocket,
      sessionStorage: LocalStorage,
    },
    onError: (error: unknown) => {
      if (generation !== streamClientGeneration) {
        return
      }
      logger.error({ err: error }, 'OpenSea Stream Client error')
      connectionState.lastError = error as Error
      connectionState.isConnected = false

      // Check if it's a 502 error specifically and provide context
      const errorMessage =
        error instanceof Error ? error.message : String(error)
      if (
        errorMessage.includes('502') ||
        errorMessage.includes('Bad Gateway')
      ) {
        logger.warn(
          'Detected 502 Bad Gateway error - OpenSea server issue. Automatic reconnection will be attempted with exponential backoff.'
        )
      }

      // Schedule reconnection for connection errors
      if (
        errorMessage.includes('WebSocket') ||
        errorMessage.includes('Connection') ||
        errorMessage.includes('502')
      ) {
        scheduleReconnection()
      }
    },
  })

  // Do not mark connected or reset reconnectAttempts here — Phoenix may still
  // be connecting. Confirmation happens when a stream event arrives.
  logger.info('OpenSea Stream Client initialized with error handling')

  // Start health check monitoring
  if (!healthCheckInterval) {
    startHealthCheckMonitoring()
  }

  return client
}

// Schedule reconnection with exponential backoff
function scheduleReconnection() {
  if (reconnectTimeout) {
    clearTimeout(reconnectTimeout)
  }

  if (connectionState.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
    logger.error(
      { MAX_RECONNECT_ATTEMPTS },
      'Max reconnection attempts reached. Stopping reconnection attempts. Falling back to API polling only for OpenSea events.'
    )
    return
  }

  const delay = getReconnectDelay(connectionState.reconnectAttempts)
  connectionState.reconnectAttempts++

  logger.info(
    {
      attempt: connectionState.reconnectAttempts,
      maxAttempts: MAX_RECONNECT_ATTEMPTS,
      delaySeconds: delay / 1000,
    },
    'Scheduling OpenSea WebSocket reconnection attempt'
  )

  reconnectTimeout = setTimeout(() => {
    logger.info(
      {
        attempt: connectionState.reconnectAttempts,
        maxAttempts: MAX_RECONNECT_ATTEMPTS,
      },
      'Attempting OpenSea WebSocket reconnection'
    )
    try {
      openseaStreamClient = initializeOpenSeaStreamClient()
      setupStreamEventHandlers(openseaStreamClient)
    } catch (error) {
      logger.error(
        { err: error },
        'Failed to reinitialize OpenSea Stream Client'
      )
      scheduleReconnection()
    }
  }, delay)
}

// Health check monitoring
function startHealthCheckMonitoring() {
  healthCheckInterval = setInterval(() => {
    const now = Date.now()
    const timeSinceLastConnect = connectionState.lastConnectTime
      ? now - connectionState.lastConnectTime
      : Infinity

    if (!connectionState.isConnected) {
      if (connectionState.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
        logger.warn(
          'OpenSea WebSocket health check: max reconnects reached, relying on API polling'
        )
      } else {
        logger.warn(
          'OpenSea WebSocket health check: Connection lost, reconnection should be in progress'
        )
      }
    } else if (timeSinceLastConnect > 600000) {
      // 10 minutes
      logger.info(
        { stableMinutes: Math.round(timeSinceLastConnect / 60000) },
        'OpenSea WebSocket health check: Connection stable'
      )
    }

    // Log connection stats
    if (connectionState.reconnectAttempts > 0) {
      logger.info(
        {
          reconnectAttempts: connectionState.reconnectAttempts,
          isConnected: connectionState.isConnected,
        },
        'OpenSea WebSocket stats'
      )
    }
  }, CONNECTION_HEALTH_CHECK_INTERVAL)
}

// Setup stream event handlers
function setupStreamEventHandlers(client: OpenSeaStreamClient) {
  // Wildcard `*` is required: OpenSea topics are collection slugs, not contract
  // addresses, and Art Blocks/Engine/Studio inventory is tracked by contract.
  client.onItemListed('*', async (event) => {
    markOpenSeaConnected()
    if (!PRODUCTION_MODE) {
      return
    }
    try {
      // Get all contracts (ensures async contracts are loaded)
      const allContracts = Object.values(CORE_CONTRACTS)
        .concat(Object.values(COLLAB_CONTRACTS))
        .concat(Object.values(EXPLORATIONS_CONTRACTS))
        .concat(STUDIO_CONTRACTS)
        .concat(ENGINE_CONTRACTS)

      if (event.payload && event.payload.item && event.payload.item.nft_id) {
        const nftId = event.payload.item.nft_id

        if (isTrackedContract(nftId, allContracts)) {
          // Process the listing with the old OpenSeaListBot for now
          // This is the primary source for listings
          openSeaListBot.handleListingEvent(event).catch((err) => {
            logger.error({ err }, 'Error processing OpenSea listing event')
          })
        }
      }
    } catch (error) {
      logger.error({ err: error }, 'Error handling OpenSea listing event')
    }
  })

  client.onItemSold('*', async (event) => {
    markOpenSeaConnected()
    if (!PRODUCTION_MODE) {
      return
    }
    try {
      // Get all contracts (ensures async contracts are loaded)
      const allContracts = Object.values(CORE_CONTRACTS)
        .concat(Object.values(COLLAB_CONTRACTS))
        .concat(Object.values(EXPLORATIONS_CONTRACTS))
        .concat(STUDIO_CONTRACTS)
        .concat(ENGINE_CONTRACTS)

      if (event.payload && event.payload.item && event.payload.item.nft_id) {
        const nftId = event.payload.item.nft_id

        if (isTrackedContract(nftId, allContracts)) {
          // Parse the NFT ID to get contract and token info
          const parts = nftId.split('/')
          const contractAddress = parts[1]?.toLowerCase()
          const tokenId = parts[2]

          // Register this sale with the polling bot to avoid duplicate processing
          if (openSeaEventsBot && event.payload.transaction) {
            const seller = event.payload.maker.address || ''
            const buyer = event.payload.taker.address || ''
            openSeaEventsBot.registerStreamSale(
              event.payload.transaction.hash,
              contractAddress,
              tokenId,
              seller,
              buyer
            )
          }

          // Process the sale with the old OpenSeaSaleBot for now
          // This is the primary source for sales
          openSeaSaleBot.handleSaleEvent(event).catch((err: unknown) => {
            logger.error({ err }, 'Error processing OpenSea sale event')
          })
        }
      }
    } catch (error) {
      logger.error({ err: error }, 'Error handling OpenSea sale event')
    }
  })
}

// Utility function to get connection statistics
function getOpenSeaConnectionStats() {
  return {
    isConnected: connectionState.isConnected,
    reconnectAttempts: connectionState.reconnectAttempts,
    lastError: connectionState.lastError?.message,
    lastConnectTime: connectionState.lastConnectTime,
    uptime: connectionState.lastConnectTime
      ? Date.now() - connectionState.lastConnectTime
      : 0,
    config: {
      maxReconnectAttempts: MAX_RECONNECT_ATTEMPTS,
      initialReconnectDelay: INITIAL_RECONNECT_DELAY,
      maxReconnectDelay: MAX_RECONNECT_DELAY,
      healthCheckInterval: CONNECTION_HEALTH_CHECK_INTERVAL,
    },
  }
}

// Expose stats for debugging (global for console access)
if (typeof global !== 'undefined') {
  ;(
    global as { getOpenSeaConnectionStats?: typeof getOpenSeaConnectionStats }
  ).getOpenSeaConnectionStats = getOpenSeaConnectionStats
}

// OpenSea Stream Bots - constructed here; stream and poll start in startProductionBots.
const openSeaListBot = new OpenSeaListBot(discordClient)
const openSeaSaleBot = new OpenSeaSaleBot(discordClient, abTwitterBot) // Primary sales handler
botsToCleanup.push(openSeaListBot)
botsToCleanup.push(openSeaSaleBot)

// Global reference to the polling bot for stream integration
let openSeaEventsBot: OpenSeaEventsPollBot | null = null

// Initialize new OpenSea API polling bots
const initOpenSeaApiPollingBots = async () => {
  logger.info('Initializing OpenSea API polling bots')

  // Wait for contracts to be loaded
  const studioContracts = await waitForStudioContracts()
  const engineContracts = await waitForEngineContracts()

  // Get all contracts we care about
  const allContracts = Object.values(CORE_CONTRACTS)
    .concat(Object.values(COLLAB_CONTRACTS))
    .concat(Object.values(EXPLORATIONS_CONTRACTS))
    .concat(studioContracts)
    .concat(engineContracts)

  logger.info(
    { count: allContracts.length },
    'Tracking contracts for OpenSea API polling'
  )

  // OpenSea API configuration
  const OPENSEA_API_BASE = 'https://api.opensea.io/api/v2/events'
  const API_POLL_TIME_MS = 30000 // Poll every 30 seconds (less frequent since it's backfill)
  const headers = {
    Accept: 'application/json',
    'x-api-key': process.env.OPENSEA_API_KEY,
  }

  // Initialize OpenSea API Events Bot (SALES ONLY for backfill)
  openSeaEventsBot = new OpenSeaEventsPollBot(
    OPENSEA_API_BASE, // Base URL, will be updated with parameters in constructor
    API_POLL_TIME_MS,
    discordClient,
    headers,
    abTwitterBot,
    allContracts,
    openSeaSaleBot
  )
  botsToCleanup.push(openSeaEventsBot)

  logger.info(
    'OpenSea API polling bot initialized successfully (sales backfill only)'
  )

  // GONDI's own listings never reach the OpenSea stream
  const GONDI_POLL_TIME_MS = 60000
  botsToCleanup.push(
    new GondiListPollBot(GONDI_POLL_TIME_MS, allContracts, openSeaListBot)
  )
}

// Helper function to check if an OpenSea NFT ID contains any of our tracked contracts
const isTrackedContract = (
  nftId: string,
  contractsArray: string[]
): boolean => {
  // NFT ID format: "ethereum/0x2308742aa28cc460522ff855d24a365f99deba7b/7111"
  // Extract the contract address (middle part)
  const parts = nftId.split('/')
  if (parts.length !== 3) return false

  if (parts[0] !== 'ethereum') return false

  const contractAddress = parts[1].toLowerCase()

  // Check if this contract address is in our tracked contracts
  return contractsArray.some(
    (contract) => contract.toLowerCase() === contractAddress
  )
}

/**
 * Express binds PORT immediately. OpenSea listeners start whether or not
 * Discord or Twitter is up. Each post goes to the destinations that are
 * connected. Discord login retries in the background and never exits the
 * process. ScheduleBot starts from the Discord ready handler.
 */
async function startProductionBots() {
  logger.info('Starting OpenSea listeners')
  openseaStreamClient = initializeOpenSeaStreamClient()
  setupStreamEventHandlers(openseaStreamClient)
  logger.info(
    { MAX_RECONNECT_ATTEMPTS, INITIAL_RECONNECT_DELAY, MAX_RECONNECT_DELAY },
    'OpenSea Stream Config'
  )

  initOpenSeaApiPollingBots().catch((err) => {
    logger.error({ err }, 'Error initializing OpenSea API polling bots')
  })

  logger.info('Starting Discord login in the background')
  void maintainDiscordLogin().catch((err) => {
    reportDestinationDown('discord', 'Discord login loop stopped', { err })
  })
}

if (PRODUCTION_MODE) {
  startProductionBots().catch((err) => {
    logger.error({ err }, 'Failed to start production bots')
    process.exit(1)
  })
}

// Cleanup function for OpenSea WebSocket connections
function cleanupOpenSeaConnections() {
  logger.info('Cleaning up OpenSea WebSocket connections')

  // Invalidate the current client so in-flight onError cannot reconnect
  streamClientGeneration += 1

  // Clear reconnection timeout
  if (reconnectTimeout) {
    clearTimeout(reconnectTimeout)
    reconnectTimeout = null
  }

  // Clear health check interval
  if (healthCheckInterval) {
    clearInterval(healthCheckInterval)
    healthCheckInterval = null
  }

  disconnectOpenSeaStreamClient()

  // Reset connection state
  connectionState.isConnected = false
  connectionState.reconnectAttempts = 0
}

// Handle application shutdown
process.on('SIGINT', () => {
  logger.info('Received SIGINT. Cleaning up.')
  // Cleanup OpenSea connections first
  cleanupOpenSeaConnections()
  // Cleanup all bots
  botsToCleanup.forEach((bot) => bot.cleanup())
  // Disconnect Discord client
  discordClient.destroy()
  process.exit(0)
})

process.on('SIGTERM', () => {
  logger.info('Received SIGTERM. Cleaning up.')
  // Cleanup OpenSea connections first
  cleanupOpenSeaConnections()
  // Cleanup all bots
  botsToCleanup.forEach((bot) => bot.cleanup())
  // Disconnect Discord client
  discordClient.destroy()
  process.exit(0)
})
