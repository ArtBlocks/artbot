import { WebSocket } from 'ws'
import { GondiStreamClient, GondiListing } from 'gondi/stream'
import { OpenSeaListBot } from './OpenSeaListBot'
import { logger } from '../../logger'

/**
 * Streams new listings made on GONDI's own marketplace and hands those on
 * tracked contracts to the listing bot. GONDI's own listings are not posted
 * to OpenSea, so they never reach the OpenSea stream.
 *
 * Like the OpenSea stream, it starts from the moment ArtBot boots, and
 * listings made while the socket is down are not replayed.
 */
export class GondiListStreamBot {
  private trackedContracts: Set<string>
  private listBot: OpenSeaListBot
  private stream: GondiStreamClient

  constructor(trackedContracts: string[], listBot: OpenSeaListBot) {
    this.trackedContracts = new Set(
      trackedContracts.map((address) => address.toLowerCase())
    )
    this.listBot = listBot
    this.stream = new GondiStreamClient({
      webSocketImpl: WebSocket,
      onConnected: ({ reconnected }) =>
        logger.info({ reconnected }, 'GONDI stream connected'),
      onClosed: (code) => logger.warn({ code }, 'GONDI stream closed'),
      onError: (err) => logger.warn({ err }, 'GONDI stream error'),
    })
    // Private and stealth listings are never streamed
    this.stream.onListing({ blockchains: ['ETHEREUM'] }, (listing) =>
      this.handleListing(listing)
    )
  }

  private async handleListing(listing: GondiListing) {
    const contractAddress = listing.nft.contractAddress.toLowerCase()
    if (!this.trackedContracts.has(contractAddress)) {
      return
    }
    const tokenId = listing.nft.tokenId.toString()
    logger.info(
      { orderId: listing.id, contractAddress, tokenId },
      'New GONDI listing'
    )
    await this.listBot.handleNormalizedListing({
      chainId: 1,
      contractAddress,
      tokenId,
      price: parseFloat(
        (Number(listing.price) / 10 ** listing.currency.decimals).toFixed(4)
      ),
      currency: listing.currency.symbol,
      owner: listing.maker,
      platform: 'GONDI',
      platformUrl: listing.nft.url,
    })
  }

  cleanup() {
    this.stream.disconnect()
  }
}
