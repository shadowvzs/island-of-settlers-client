import type { AdventureTheme } from "../settlement/adventure-themes";
import type { ExpeditionTheme } from "../settlement/island-discovery-policy";

/**
 * World state the player produces while playing. It lives on the live world (simulation and
 * renderers read it in place) but is saved by the game save only, never by a `.island` map:
 * fog/exploration, surveys, cleared ground, graded road heights and collected shore shells.
 *
 * Everything else the player owns (units, buildings, inventory, construction, roads and the
 * simulation) lives in the settlement/game save structures, not on the world.
 */
export interface PlayerWorldState {
  /** Exploration/permanent sight and their revisions; a map load starts from the sector fog. */
  fog: Uint8Array;
  /** Permanent exploration sources; temporary worker sight is saved separately. */
  permanentFog?: Uint8Array;
  /** Changes when units update visibility; not part of terrain generation. */
  fogRevision?: number;
  /**
   * Changes only when a hidden cell becomes explored (discovered or visible): charting and other
   * exploration readers follow it instead of every live-sight change of `fogRevision`.
   */
  exploredRevision?: number;
  /** Unsaved presentation override; never replaces exploration/permanent sight layers. */
  fogDisplayDisabled?: boolean;
  /** Collected shore shells that reappeared elsewhere: flat [shell index, x, z, ...]. */
  shoreShellMoves?: number[];
  /** Runtime-only survey flags before Development's reveal-ore override; never serialized in a map. */
  surveyedBeforeReveal?: [number, boolean][];
  /** Rock formation footprint (cell layer, 1 = rock at walking height), derived from `rockFormations`. */
  formationFootprint?: Uint8Array;
  /**
   * Road room under rock formations (road node grid, `FORMATION_ROAD` values), derived from `rockFormations` with
   * the footprint: gates too narrow or low for a road stay walkable but refuse roads.
   */
  formationRoadClearance?: Uint8Array;
  /** Permanently cleared stone footprints, including invisible quarry seams. */
  clearedStoneGround?: Uint8Array;
  /** Derived road/building clearance for procedural rock generation and editor rebuilds. */
  settlementGroundClearance?: Uint8Array;
  /** Stable road-grading source and last result; external edits replace only changed source vertices. */
  roadGradeBase?: Float32Array;
  roadGradeApplied?: Float32Array;
  /** Boot repaired road elevations before terrain and rock meshes were built. Consumed on restore. */
  settlementRoadTerrainPrepared?: boolean;
}

/**
 * Transient live-world state that is neither map content nor player progress: render caches and
 * revision counters. It travels with the live world and worker transfers, never with a map file.
 */
export interface WorldRuntime extends PlayerWorldState {
  /** Changes whenever the build class changes while playing (a felled tree). */
  buildRevision?: number;
  /** Derived height/water edit revision; independent of trees and construction. */
  terrainRevision?: number;
  /** Adventure presentation metadata; restored from the persisted island offer on game load. */
  adventureTheme?: AdventureTheme;
  /** Transient expedition rendering metadata; restored from its saved island record on load. */
  expeditionKind?: "adventure" | "colony";
  expeditionTheme?: ExpeditionTheme;
}
