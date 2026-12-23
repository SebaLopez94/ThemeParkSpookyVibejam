import {
  ChallengeDefinition,
  DecorationType,
  ResearchNode,
  RideType,
  ShopType
} from '../types';

/**
 * Research tree. Two cheap side projects, then two ride branches that meet at
 * the coaster:
 *
 *   Macabre Props            Voodoo Trinkets
 *   Eye of Doom ──▶ House of Screams ──┐
 *                                      ├──▶ Terror Coaster (either branch)
 *   Kraken ──────▶ Infernal Tower ─────┘
 *
 * The gentle branch (Ferris Wheel, Haunted House) suits relaxers, the wild one
 * (Kraken, Infernal Tower) suits thrill seekers.
 */
export const RESEARCH_NODES: ResearchNode[] = [
  {
    id: 'research_macabre_props',
    name: 'Macabre Props',
    description: 'Unlock the Skeleton and Frankenstein props - stronger scenery for a growing park.',
    cost: 350,
    duration: 35,
    unlocks: [DecorationType.SKELETON_DECORATION, DecorationType.FRANKENSTEIN_DECORATION],
    dependencies: []
  },
  {
    id: 'research_voodoo_trinkets',
    name: 'Voodoo Trinkets',
    description: 'Unlock the Voodoo Shop - happy guests with spare cash buy souvenirs.',
    cost: 450,
    duration: 40,
    unlocks: [ShopType.GIFT_SHOP],
    dependencies: []
  },
  {
    id: 'research_eye_of_doom',
    name: 'Eye of Doom Blueprints',
    description: 'Unlock the Ferris Wheel - a gentle ride that relaxed guests love.',
    cost: 700,
    duration: 50,
    unlocks: [RideType.FERRIS_WHEEL],
    dependencies: []
  },
  {
    id: 'research_kraken',
    name: 'Kraken Summoning',
    description: 'Unlock the Kraken Ride - a big, wild ride with room for ten guests per cycle.',
    cost: 1300,
    duration: 70,
    unlocks: [RideType.KRAKEN_RIDE],
    dependencies: []
  },
  {
    id: 'research_haunted_house',
    name: 'House of Screams',
    description: 'Unlock the Haunted House - a premium walk-through horror experience.',
    cost: 2200,
    duration: 90,
    unlocks: [RideType.HAUNTED_HOUSE],
    dependencies: ['research_eye_of_doom']
  },
  {
    id: 'research_infernal_tower',
    name: 'Infernal Engineering',
    description: 'Unlock the Infernal Tower - a drop tower for guests chasing pure panic.',
    cost: 3400,
    duration: 110,
    unlocks: [RideType.INFERNAL_TOWER],
    dependencies: ['research_kraken']
  },
  {
    id: 'research_terror_coaster',
    name: 'Terror Coaster Engineering',
    description: 'Unlock the Roller Coaster - the most thrilling and profitable ride in the park.',
    cost: 5500,
    duration: 150,
    unlocks: [RideType.ROLLER_COASTER],
    dependencies: [],
    dependenciesAny: ['research_haunted_house', 'research_infernal_tower']
  }
];

/**
 * Challenges across 5 tiers. All are visible from the start.
 *
 * Rules the numbers follow:
 * - Nothing completes on its own: an empty or untouched park earns no reward.
 * - Everything is reachable under the mobile visitor cap (see MAX_VISITORS_MOBILE);
 *   `tests/progression.test.ts` checks this.
 * - `profit_streak` targets are dollars of operating profit per minute.
 * - `happiness_streak` challenges set `minVisitors`: a handful of delighted guests in
 *   a park that just opened does not count.
 * - Reward stars are permanent rating prestige (see PRESTIGE_PER_REWARD_STAR).
 *
 * Ids are stable: they are stored in save files.
 */
export const INITIAL_CHALLENGES: ChallengeDefinition[] = [

  // ── TIER I  The Gates Open ───────────────────────────────────────────────
  {
    id: 'challenge_first_ride',
    title: 'Summon the Screams',
    description: 'Build 1 ride.',
    type: 'ride_count',
    target: 1,
    reward: { money: 200, rating: 2 },
    tier: 1
  },
  {
    id: 'challenge_first_shop',
    title: 'Feed the Damned',
    description: 'Build 1 shop.',
    type: 'shop_count',
    target: 1,
    reward: { money: 150, rating: 1 },
    tier: 1
  },
  {
    id: 'challenge_visitors_15',
    title: 'First Sacrifices',
    description: 'Attract 20 visitors.',
    type: 'visitor_count',
    target: 20,
    reward: { money: 250, rating: 2 },
    tier: 1
  },

  // ── TIER II  The Haunting Begins ─────────────────────────────────────────
  {
    id: 'challenge_decorations_3',
    title: 'Dark Atmosphere',
    description: 'Place 6 decorations.',
    type: 'decoration_count',
    target: 6,
    reward: { money: 200, rating: 2 },
    tier: 2
  },
  {
    id: 'challenge_visitors_30',
    title: 'Ghost Crowd',
    description: 'Attract 60 visitors.',
    type: 'visitor_count',
    target: 60,
    reward: { money: 350, rating: 2 },
    tier: 2
  },
  {
    id: 'challenge_first_restroom',
    title: 'Necessary Evil',
    description: 'Build 1 service building.',
    type: 'service_count',
    target: 1,
    reward: { money: 150, rating: 1 },
    tier: 2
  },
  {
    id: 'challenge_happiness_1',
    title: 'Happy Haunting',
    description: 'Happiness above 66 for 40s with 30+ guests.',
    type: 'happiness_streak',
    target: 66,
    duration: 40,
    minVisitors: 30,
    reward: { money: 400, rating: 3 },
    tier: 2
  },
  {
    id: 'challenge_profit_1',
    title: 'Blood Money',
    description: 'Earn $350/min profit for 45s.',
    type: 'profit_streak',
    target: 350,
    duration: 45,
    reward: { money: 400, rating: 2 },
    tier: 2
  },

  // ── TIER III  A Real Nightmare ───────────────────────────────────────────
  {
    id: 'challenge_all_shops',
    title: 'Catering to Chaos',
    description: 'Build 3 shops.',
    type: 'shop_count',
    target: 3,
    reward: { money: 350, rating: 2 },
    tier: 3
  },
  {
    id: 'challenge_visitors_60',
    title: 'The Masses Arrive',
    description: 'Attract 150 visitors.',
    type: 'visitor_count',
    target: 150,
    reward: { money: 500, rating: 3 },
    tier: 3
  },
  {
    id: 'challenge_three_rides',
    title: 'Triple Threat',
    description: 'Build 3 rides.',
    type: 'ride_count',
    target: 3,
    reward: { money: 600, rating: 3 },
    tier: 3
  },
  {
    id: 'challenge_rating_50',
    title: 'Rising Dread',
    description: 'Reach 65 park rating.',
    type: 'rating_threshold',
    target: 65,
    reward: { money: 600, rating: 0 },
    tier: 3
  },

  // ── TIER IV  Empire of Fear ──────────────────────────────────────────────
  {
    id: 'challenge_visitors_100',
    title: 'The Haunted Hundreds',
    description: 'Attract 300 visitors.',
    type: 'visitor_count',
    target: 300,
    reward: { money: 800, rating: 4 },
    tier: 4
  },
  {
    id: 'challenge_active_15',
    title: 'Packed Graveyard',
    description: '45 visitors at once.',
    type: 'active_visitors',
    target: 45,
    reward: { money: 700, rating: 3 },
    tier: 4
  },
  {
    id: 'challenge_happiness_2',
    title: 'Waves of Delight',
    description: 'Happiness above 70 for 60s with 60+ guests.',
    type: 'happiness_streak',
    target: 70,
    duration: 60,
    minVisitors: 60,
    reward: { money: 900, rating: 4 },
    tier: 4
  },
  {
    id: 'challenge_rating_70',
    title: 'Crowned in Darkness',
    description: 'Reach 78 park rating.',
    type: 'rating_threshold',
    target: 78,
    reward: { money: 1000, rating: 0 },
    tier: 4
  },
  {
    id: 'challenge_profit_2',
    title: 'Sustained Terror',
    description: 'Earn $500/min profit for 2 minutes.',
    type: 'profit_streak',
    target: 500,
    duration: 120,
    reward: { money: 1000, rating: 4 },
    tier: 4
  },

  // ── TIER V  Legend of the Damned ─────────────────────────────────────────
  {
    id: 'challenge_visitors_200',
    title: 'Haunted Empire',
    description: 'Attract 600 visitors.',
    type: 'visitor_count',
    target: 600,
    reward: { money: 1500, rating: 5 },
    tier: 5
  },
  {
    id: 'challenge_happiness_3',
    title: 'The Perfect Nightmare',
    description: 'Happiness above 73 for 90s with 70+ guests.',
    type: 'happiness_streak',
    target: 73,
    duration: 90,
    minVisitors: 70,
    reward: { money: 1500, rating: 5 },
    tier: 5
  },
  {
    id: 'challenge_rating_85',
    title: 'Nightmare Crowned',
    description: 'Reach 88 park rating.',
    type: 'rating_threshold',
    target: 88,
    reward: { money: 2000, rating: 0 },
    tier: 5
  }
];
