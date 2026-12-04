/**
 * Real Thru Wallet (passkey wallet) transactions on Betanet, recorded on
 * 4 December 2026 from the maintainer's two wallets, with his permission:
 *   wallet 1  tavb8tQ1hVHwYr2kAtPQaP23kLKjCYoXlv4kH7QxLXe34f
 *   wallet 2  taAh2rk6vbVxVfzt1yUQkNL9ArlV_nasFNabZfi7DO-K_d
 * Both hold UUSD (mint tac_rV85…, 6 decimals) from the Betanet faucet.
 */
import type { TransactionDetail } from '../src/types.js';

export const WALLET_1 = 'tavb8tQ1hVHwYr2kAtPQaP23kLKjCYoXlv4kH7QxLXe34f';
export const WALLET_2 = 'taAh2rk6vbVxVfzt1yUQkNL9ArlV_nasFNabZfi7DO-K_d';
/** Each wallet's UUSD token account. */
export const WALLET_1_USD = 'tazUz7pB-PTRrmVyBeygJjToUZLEkpQeClH8AMr6PDad5O';
export const WALLET_2_USD = 'ta5QSK083Wb8XAQF3aM5f4uwmJ2y-Uo_KiN79KzwQsMvih';
export const UUSD_MINT = 'tac_rV85xIbDw3lZ33fHXrW8K6I9NpbmPJBS58-tDWVPNj';
export const FAUCET_VAULT = 'taTigKYAf5mNxUNUVXeXq1HQodKc07DBzF4Pl7tCi1iXxt';
/** The UUSD account the failed send tried to create for the faucet vault. */
export const VAULT_USD = 'tajHb9Rd0r1Mr3S-nkimvbmDL5mrtYzzHR4Uu730OQ4B6h';

/** Token program: creates wallet 1's UUSD account (one initialize_account event). */
export const INIT_WALLET_1_USD: TransactionDetail = {
  "slot": 2722018,
  "signature": "tsuyH6paSmaCJ8CJfm60KQRkXvqSC3jKpdFtUAVmlCk_-EWuU-PAgc80wQNvEJU9wsPYa7cH00dovjeq5sch4tCx0y",
  "consensusStatus": {
    "label": "Included",
    "kind": "success"
  },
  "executionError": {
    "vmErrorStatus": {
      "label": "Success",
      "kind": "success"
    },
    "vmError": 0,
    "userErrorCode": "0"
  },
  "executionResultValue": "0",
  "fee": "0",
  "computeUnits": {
    "requested": "300000000",
    "consumed": "50374"
  },
  "stateUnits": {
    "requested": "1",
    "consumed": "1"
  },
  "memoryUnits": {
    "requested": "10000",
    "consumed": "4"
  },
  "blockTimestampNs": "1796282331773090717",
  "nonce": "2",
  "flags": 0,
  "feePayer": "taBnHrasEBeuN5MT3k0j7O6Hjg-K6ry8tZxrfo8fDOyWNU",
  "program": "taTOKEN7TE2HRGzqz7EjLibc6ieCwuXys5Bhb2-Sq8ZZ_1",
  "transactionSize": 415,
  "accounts": {
    "readWriteAccounts": [
      "tazUz7pB-PTRrmVyBeygJjToUZLEkpQeClH8AMr6PDad5O"
    ],
    "readOnlyAccounts": [
      "tac_rV85xIbDw3lZ33fHXrW8K6I9NpbmPJBS58-tDWVPNj",
      "tavb8tQ1hVHwYr2kAtPQaP23kLKjCYoXlv4kH7QxLXe34f"
    ]
  },
  "events": {
    "events": [
      {
        "programAddress": "taTOKEN7TE2HRGzqz7EjLibc6ieCwuXys5Bhb2-Sq8ZZ_1",
        "payloadHex": "01cd4cfba41f8f4d1ae657205eca02634e85192c492941e0a51fc00cafa3c369debdbf2d4358551f062bda402d3d068fdb790b2a3098a1796fe241fb4312d77b7e73fad5f39c486c3c37959df77c75eb5bc2ba23d3696e63c9052e7cfad0d654f3"
      }
    ],
    "eventsCount": 1,
    "eventsSize": 97
  },
  "instructions": {
    "instruction": "010200030004000000000000000000000000000000000000000000000000000000000000000000d388290000000080000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000",
    "instructionDataSize": 143,
    "programAddress": "taTOKEN7TE2HRGzqz7EjLibc6ieCwuXys5Bhb2-Sq8ZZ_1"
  }
};

/** Wallet 1 sends 1,000 UUSD to the faucet vault through Multicall: create the vault's UUSD account, then transfer. The wallet asked for 0 state units and creating the account needs 1, so it failed (Out of state units) and emitted no events. */
export const FAILED_SEND: TransactionDetail = {
  "slot": 2881115,
  "signature": "tsYbwK3ePjYrodGtL0FhAb9qgQQbHkEO9PX2fl_lKgDuXFp0NFE-flGOIufbLPAFeM4zKVwQqPpgl_P2cA3AjvBR8Q",
  "consensusStatus": {
    "label": "Included",
    "kind": "success"
  },
  "executionError": {
    "vmErrorStatus": {
      "label": "State Units Exhausted",
      "kind": "failed"
    },
    "vmError": -763,
    "userErrorCode": "0"
  },
  "executionResultValue": "18446744073709551610",
  "fee": "0",
  "computeUnits": {
    "requested": "300000000",
    "consumed": "107386"
  },
  "stateUnits": {
    "requested": "0",
    "consumed": "1"
  },
  "memoryUnits": {
    "requested": "10000",
    "consumed": "11"
  },
  "blockTimestampNs": "1796342571721311518",
  "nonce": "3",
  "flags": 0,
  "feePayer": "taJJI3sQ2ShA9yq31dTSoaZri-_aWgTXuonCKyqLokVhFD",
  "program": "taPASSIvjIgz2kZ1CIIhvbT00XV9Ve5kZ2I9uDLanzIgbA",
  "transactionSize": 660,
  "accounts": {
    "readWriteAccounts": [
      "tajHb9Rd0r1Mr3S-nkimvbmDL5mrtYzzHR4Uu730OQ4B6h",
      "tavb8tQ1hVHwYr2kAtPQaP23kLKjCYoXlv4kH7QxLXe34f",
      "tazUz7pB-PTRrmVyBeygJjToUZLEkpQeClH8AMr6PDad5O"
    ],
    "readOnlyAccounts": [
      "taMULTIsEUjoNbAJ13_s5LGWnqJg3-HjHZqeM_vukdrOm9",
      "taTOKEN7TE2HRGzqz7EjLibc6ieCwuXys5Bhb2-Sq8ZZ_1",
      "taTigKYAf5mNxUNUVXeXq1HQodKc07DBzF4Pl7tCi1iXxt",
      "tac_rV85xIbDw3lZ33fHXrW8K6I9NpbmPJBS58-tDWVPNj"
    ]
  },
  "events": {
    "events": [],
    "eventsCount": 0,
    "eventsSize": 0
  },
  "instructions": {
    "instruction": "0103000100000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000500b200000000000000020006008f000000000000000102000800070000000000000000000000000000000000000000000000000000000000000000004bf62b000000008000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000006000d00000000000000020400020000ca9a3b00000000",
    "instructionDataSize": 260,
    "programAddress": "taPASSIvjIgz2kZ1CIIhvbT00XV9Ve5kZ2I9uDLanzIgbA"
  }
};

/** Wallet 2 sends 1 UUSD to wallet 1: validate (passkey) calling the Token program's transfer directly. One Wallet program event, one Token transfer event. */
export const WALLET_SEND: TransactionDetail = {
  "slot": 2965846,
  "signature": "tsDxxrViZfUGXZEtRCRkfldSBBASs6Wrfip4d0aeF12X8xF8C7QbAGDTu4szcnh4Is-QhHeur3f5QTv5JjrvV-Dxwu",
  "consensusStatus": {
    "label": "Included",
    "kind": "success"
  },
  "executionError": {
    "vmErrorStatus": {
      "label": "Success",
      "kind": "success"
    },
    "vmError": 0,
    "userErrorCode": "0"
  },
  "executionResultValue": "0",
  "fee": "0",
  "computeUnits": {
    "requested": "300000000",
    "consumed": "41416921"
  },
  "stateUnits": {
    "requested": "0",
    "consumed": "0"
  },
  "memoryUnits": {
    "requested": "10000",
    "consumed": "11"
  },
  "blockTimestampNs": "1796387682045725173",
  "nonce": "5",
  "flags": 0,
  "feePayer": "taQyXrbLbUSQ2mZAzULJqrX5J2uWOaLY9KdHvgW5Rqq15O",
  "program": "taPASSIvjIgz2kZ1CIIhvbT00XV9Ve5kZ2I9uDLanzIgbA",
  "transactionSize": 602,
  "accounts": {
    "readWriteAccounts": [
      "taAh2rk6vbVxVfzt1yUQkNL9ArlV_nasFNabZfi7DO-K_d",
      "tazUz7pB-PTRrmVyBeygJjToUZLEkpQeClH8AMr6PDad5O",
      "ta5QSK083Wb8XAQF3aM5f4uwmJ2y-Uo_KiN79KzwQsMvih"
    ],
    "readOnlyAccounts": [
      "taTOKEN7TE2HRGzqz7EjLibc6ieCwuXys5Bhb2-Sq8ZZ_1"
    ]
  },
  "events": {
    "events": [
      {
        "programAddress": "taPASSIvjIgz2kZ1CIIhvbT00XV9Ve5kZ2I9uDLanzIgbA",
        "payloadHex": "01021dab93abdb57155fcedd7251090d2fd02b955fe76ac14d69b65f8bb0cef8af0100000000000000"
      },
      {
        "programAddress": "taTOKEN7TE2HRGzqz7EjLibc6ieCwuXys5Bhb2-Sq8ZZ_1",
        "payloadHex": "02e5048ad3cdd66fc5c0405dda3397f8bb0989db2f94a3f2a237bf4acf042c32f8cd4cfba41f8f4d1ae657205eca02634e85192c492941e0a51fc00cafa3c369de40420f0000000000c00d2a278c0400004076547b8e040000"
      }
    ],
    "eventsCount": 2,
    "eventsSize": 130
  },
  "instructions": {
    "instruction": "01020000effe7175970ed186039ed95bcaab0606ee40e2d73adec309f04bdf3968ec7c3e7ba1c9554fa982fdef7bef39470f881611915ddb15cb936edb8c7865066911882500a6009c08189b514c3744b3db996b168cdac27655868c6d60cdf4aaa719f1dcb21ecb1d000000007b2274797065223a22776562617574686e2e676574222c226368616c6c656e6765223a22315857775853447a67436436584f6c49334647665a644a644e33377536505a76776b44665455374f5f3249222c226f726967696e223a2268747470733a2f2f6170702e7469642e7368222c2263726f73734f726967696e223a747275652c22746f704f726967696e223a2268747470733a2f2f77616c6c65742e7469642e7368227d05000d00000000000000020400030040420f0000000000",
    "instructionDataSize": 298,
    "programAddress": "taPASSIvjIgz2kZ1CIIhvbT00XV9Ve5kZ2I9uDLanzIgbA"
  }
};

/** Raw data of the two UUSD token accounts, from GetRawAccount: type, mint, owner, amount, state. */
export const WALLET_1_USD_DATA = '0273fad5f39c486c3c37959df77c75eb5bc2ba23d3696e63c9052e7cfad0d654f3bdbf2d4358551f062bda402d3d068fdb790b2a3098a1796fe241fb4312d77b7e4076547b8e04000000';
export const WALLET_2_USD_DATA = '0273fad5f39c486c3c37959df77c75eb5bc2ba23d3696e63c9052e7cfad0d654f3021dab93abdb57155fcedd7251090d2fd02b955fe76ac14d69b65f8bb0cef8afc00d2a278c04000000';
