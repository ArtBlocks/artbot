import { OpenSeaListBot } from './OpenSeaListBot'
import { logger } from '../../logger'

/**
 * GONDI's public GraphQL API (no key needed). GONDI's own listings are not
 * posted to OpenSea, so they never reach the OpenSea stream.
 */
const GONDI_GRAPHQL_URL = 'https://api.gondi.xyz/lending/graphql'
const GONDI_COLLECTION_URL = 'https://www.gondi.xyz/collections/'
const REQUEST_TIMEOUT_MS = 15000
// Listings are indexed a little after they are signed, so each poll re-reads
// this window and relies on seenOrderIds to post each listing once.
const LOOKBACK_MS = 60 * 60 * 1000
const SEEN_ORDER_TTL_MS = 2 * LOOKBACK_MS
const MAX_PAGES = 10
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'

// Mainnet currencies GONDI listings are priced in
const CURRENCIES: Record<string, { symbol: string; decimals: number }> = {
  [ZERO_ADDRESS]: { symbol: 'ETH', decimals: 18 },
  '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2': {
    symbol: 'WETH',
    decimals: 18,
  },
  '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': { symbol: 'USDC', decimals: 6 },
}

// Active GONDI asks across every collection, newest first
const LISTINGS_QUERY = `query GondiListings($after: String) {
  listOrdersV2(marketplaces: [NATIVE], side: ASK, statuses: [Active], first: 20, after: $after, sortBy: [{field: CREATED_DATE, order: DESC}]) {
    pageInfo { hasNextPage endCursor }
    edges { node {
      id createdDate price currencyAddress taker stealth
      ... on SingleNFTOrder {
        maker
        nft { tokenId collection { slug contractData { contractAddress blockchain } } }
      }
    } }
  }
}`

interface GondiListing {
  id: string
  createdDate: string
  price: string
  currencyAddress: string
  taker: string
  stealth: boolean
  maker?: string
  nft?: {
    tokenId: string
    collection: {
      slug: string
      contractData: { contractAddress: string; blockchain: string } | null
    } | null
  }
}

interface ListingsPage {
  listOrdersV2: {
    pageInfo: { hasNextPage: boolean; endCursor: string | null }
    edges: { node: GondiListing }[]
  }
}

/**
 * Polls GONDI's public API for new listings on GONDI's own marketplace and
 * hands those on tracked contracts to the listing bot.
 */
export class GondiListPollBot {
  private trackedContracts: Set<string>
  private listBot: OpenSeaListBot
  private seenOrderIds = new Map<string, number>()
  private primed = false
  private isPolling = false
  private intervalId?: NodeJS.Timeout

  constructor(
    refreshRateMs: number,
    trackedContracts: string[],
    listBot: OpenSeaListBot
  ) {
    this.trackedContracts = new Set(
      trackedContracts.map((address) => address.toLowerCase())
    )
    this.listBot = listBot
    void this.poll()
    this.intervalId = setInterval(() => void this.poll(), refreshRateMs)
  }

  private async poll() {
    if (this.isPolling) {
      return
    }
    this.isPolling = true
    try {
      const listings = await this.fetchRecentListings()
      for (const listing of listings) {
        if (this.seenOrderIds.has(listing.id)) {
          continue
        }
        this.seenOrderIds.set(listing.id, Date.now())
        // The first poll only records what is already listed, as the OpenSea
        // stream starts from the moment ArtBot boots.
        if (this.primed) {
          await this.handleListing(listing)
        }
      }
      this.primed = true
      this.cleanupSeenOrders()
    } catch (err) {
      logger.warn({ err }, 'Error polling GONDI listings')
    } finally {
      this.isPolling = false
    }
  }

  /** Listings created in the lookback window, oldest first so posts keep their order */
  private async fetchRecentListings(): Promise<GondiListing[]> {
    const since = Date.now() - LOOKBACK_MS
    const listings: GondiListing[] = []
    let after: string | null = null
    for (let page = 0; page < MAX_PAGES; page++) {
      const data: ListingsPage = await gondiQuery<ListingsPage>(
        LISTINGS_QUERY,
        { after }
      )
      const nodes = data.listOrdersV2.edges.map((edge) => edge.node)
      const recent = nodes.filter(
        (node) => new Date(node.createdDate).getTime() >= since
      )
      listings.push(...recent)
      if (
        recent.length < nodes.length ||
        !data.listOrdersV2.pageInfo.hasNextPage
      ) {
        break
      }
      after = data.listOrdersV2.pageInfo.endCursor
    }
    return listings.reverse()
  }

  private async handleListing(listing: GondiListing) {
    const collection = listing.nft?.collection
    const contractData = collection?.contractData
    if (
      !listing.nft ||
      !listing.maker ||
      !collection ||
      !contractData ||
      contractData.blockchain !== 'ethereum' ||
      !this.trackedContracts.has(contractData.contractAddress.toLowerCase())
    ) {
      return
    }
    // Private and stealth listings are not public, so they are not announced
    if (listing.taker !== ZERO_ADDRESS || listing.stealth) {
      return
    }
    const currency = CURRENCIES[listing.currencyAddress.toLowerCase()]
    if (!currency) {
      logger.warn(
        { orderId: listing.id, currencyAddress: listing.currencyAddress },
        'Skipping GONDI listing in an unknown currency'
      )
      return
    }

    const tokenId = listing.nft.tokenId
    logger.info(
      {
        orderId: listing.id,
        contractAddress: contractData.contractAddress,
        tokenId,
      },
      'New GONDI listing'
    )
    await this.listBot.handleNormalizedListing({
      chainId: 1,
      contractAddress: contractData.contractAddress.toLowerCase(),
      tokenId,
      price: parseFloat(
        (Number(listing.price) / 10 ** currency.decimals).toFixed(4)
      ),
      currency: currency.symbol,
      owner: listing.maker,
      platform: 'GONDI',
      platformUrl: `${GONDI_COLLECTION_URL}${collection.slug}/${tokenId}`,
    })
  }

  private cleanupSeenOrders() {
    const now = Date.now()
    for (const [orderId, seenAt] of this.seenOrderIds) {
      if (now - seenAt > SEEN_ORDER_TTL_MS) {
        this.seenOrderIds.delete(orderId)
      }
    }
  }

  cleanup() {
    if (this.intervalId) {
      clearInterval(this.intervalId)
      this.intervalId = undefined
    }
    this.seenOrderIds.clear()
  }
}

async function gondiQuery<T>(
  query: string,
  variables: Record<string, unknown>
): Promise<T> {
  const response = await fetch(GONDI_GRAPHQL_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new Error(`GONDI API responded ${response.status}`)
  }
  const body = (await response.json()) as {
    data?: T
    errors?: { message: string }[]
  }
  if (body.errors?.length || !body.data) {
    throw new Error(
      `GONDI API error: ${body.errors
        ?.map((error) => error.message)
        .join('; ')}`
    )
  }
  return body.data
}
