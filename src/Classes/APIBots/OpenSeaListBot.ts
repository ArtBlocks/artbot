import { Client, ColorResolvable, EmbedBuilder } from 'discord.js'
import {
  BAN_ADDRESSES,
  sendEmbedToListChannels,
} from '../../Utils/activityTriager'
import {
  LISTING_UTM,
  ensOrAddress,
  getCollectionType,
  getTokenApiUrl,
  getTokenUrl,
  replaceVideoWithGIF,
  parseNftId,
  getCurationStatus,
  buildEmbedTitle,
  cleanupTimestampCache,
  IDENTICAL_TOLERANCE,
  EVENT_DEDUP_TTL_MS,
  CLEANUP_INTERVAL_MS,
  ArtBlocksTokenData,
} from './utils'
import { ItemListedEvent } from '@opensea/stream-js'
import { logger } from '../../logger'

export interface NormalizedListing {
  chainId: number
  contractAddress: string
  tokenId: string
  price: number
  currency: string
  owner: string
  /** Marketplace the listing is on */
  platform: string
  /** Page to buy the token on */
  platformUrl?: string
}

/**
 * Bot for handling OpenSea stream listing events
 * Similar to ReservoirListBot but for OpenSea stream data
 */
export class OpenSeaListBot {
  private bot: Client
  private recentListings: {
    [key: string]: { price: number; timestamp: number }
  } = {}
  private listColor = '#407FDB'
  private cleanupIntervalId?: NodeJS.Timeout

  constructor(bot: Client) {
    this.bot = bot

    // Setup cleanup interval for old listings
    this.cleanupIntervalId = setInterval(() => {
      this.cleanupOldListings()
    }, CLEANUP_INTERVAL_MS)
  }

  /**
   * Cleanup listings older than TTL
   */
  private cleanupOldListings() {
    cleanupTimestampCache(this.recentListings, EVENT_DEDUP_TTL_MS)
  }

  /**
   * Main handler for OpenSea listing events
   * @param event - OpenSea stream event data
   */
  async handleListingEvent(event: ItemListedEvent) {
    try {
      await this.buildDiscordMessage(event.payload)
    } catch (err) {
      logger.error({ err }, 'Error processing OpenSea listing event')
    }
  }

  /**
   * Builds and sends Discord embed message for OpenSea listing
   * @param payload - OpenSea stream payload
   */
  async buildDiscordMessage(payload: ItemListedEvent['payload']) {
    // Parse the NFT ID to get contract and token info
    const nftInfo = parseNftId(payload.item.nft_id)
    if (!nftInfo) {
      logger.warn({ nftId: payload.item.nft_id }, 'Could not parse NFT ID')
      return
    }

    await this.handleNormalizedListing({
      chainId: nftInfo.chainId,
      contractAddress: nftInfo.contractAddress,
      tokenId: nftInfo.tokenId,
      price: parseFloat(parseFloat(payload.payment_token.eth_price).toFixed(4)),
      currency: payload.payment_token.symbol,
      owner: payload.maker.address,
      platform: 'OpenSea',
      platformUrl: payload.item.permalink,
    })
  }

  /**
   * Builds and sends the Discord embed for a listing from any marketplace
   */
  async handleNormalizedListing(listing: NormalizedListing) {
    const embed = new EmbedBuilder()
    const {
      chainId,
      contractAddress,
      tokenId,
      price,
      currency,
      owner,
      platform,
    } = listing
    const priceText = 'List Price'

    // Check for duplicate listings (same token, similar price)
    if (
      this.recentListings[tokenId] &&
      Math.abs(this.recentListings[tokenId].price - price) <=
        IDENTICAL_TOLERANCE
    ) {
      logger.debug({ tokenId, platform }, 'Skipping identical relisting')
      return
    }
    this.recentListings[tokenId] = { price, timestamp: Date.now() }

    // Apply colors and platform styling
    embed.setColor(this.listColor as ColorResolvable) // Default to general listing color

    // Skip banned addresses
    if (BAN_ADDRESSES.has(owner)) {
      logger.info({ owner, platform }, 'Skipping listing from banned address')
      return
    }

    try {
      // Get Art Blocks metadata response for the item (same as ReservoirListBot)
      const tokenApiUrl = getTokenApiUrl(chainId, contractAddress, tokenId)
      const artBlocksData = (await fetch(tokenApiUrl).then((r) =>
        r.json()
      )) as ArtBlocksTokenData
      const tokenUrl = getTokenUrl(
        artBlocksData.external_url ?? '',
        chainId,
        contractAddress,
        tokenId
      )

      const sellerText = await ensOrAddress(owner)
      const baseABProfile = 'https://www.artblocks.io/user/'
      const sellerProfile = baseABProfile + owner + LISTING_UTM

      embed.addFields(
        {
          name: `Seller (${platform})`,
          value: `[${sellerText}](${sellerProfile})`,
        },
        {
          name: priceText,
          value: `${price} ${currency}`,
          inline: true,
        }
      )

      const curationStatus = getCurationStatus(artBlocksData, contractAddress)
      const title = buildEmbedTitle(artBlocksData, contractAddress)

      // Update thumbnail image to use larger variant from Art Blocks API.
      let assetUrl = artBlocksData?.preview_asset_url
      if (assetUrl && !assetUrl.includes('undefined')) {
        assetUrl = await replaceVideoWithGIF(assetUrl)
        embed.setThumbnail(assetUrl)
      }

      // Add fields
      const fields = []
      if (curationStatus && curationStatus.trim()) {
        fields.push({
          name: 'Collection',
          value: curationStatus,
          inline: true,
        })
      }

      fields.push({
        name: 'Live Script',
        value: `[view on artblocks.io](${tokenUrl + LISTING_UTM})`,
        inline: true,
      })

      embed.addFields(...fields)

      const platformUrl = listing.platformUrl

      embed.setTitle(title)
      if (platformUrl) {
        embed.setURL(platformUrl + LISTING_UTM)
      }
      if (artBlocksData.collection_name) {
        logger.info({ name: artBlocksData.name, platform }, 'LIST')
        sendEmbedToListChannels(
          this.bot,
          embed,
          artBlocksData,
          await getCollectionType(contractAddress)
        )
      }
    } catch (error) {
      logger.error({ err: error, platform }, 'Error building listing message')
    }
  }

  /**
   * Cleanup method to be called when the bot is being destroyed
   */
  cleanup() {
    if (this.cleanupIntervalId) {
      clearInterval(this.cleanupIntervalId)
      this.cleanupIntervalId = undefined
    }
    this.recentListings = {}
  }
}
