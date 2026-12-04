import { describe, expect, it } from "vitest";
// @ts-ignore — the Worker entrypoint is plain JavaScript and imported at runtime by Vitest.
import { normalizeState, mergeInitialState } from "./index.js";

const state = {
  events: [{id:4607541,eventName:"Mena, Facundo - Turcanu, Radu David",leagueId:21787,leagueName:"ATP Challenger Bogota",startingOn:"2026-12-04T16:00:00Z",isLive:false}],
  markets: [{id:494918425,eventId:4607541,name:"Zwycięzca",isSuspended:false,marketType:{id:175,name:"Zwycięzca",marketGroupIds:[1]}}],
  selections: [
    {id:1209349327,eventId:4607541,marketId:494918425,name:"Mena, Facundo",trueOdds:1.38,status:"Active"},
    {id:1209349328,eventId:4607541,marketId:494918425,name:"Turcanu, Radu David",trueOdds:2.65,status:"Active"}
  ]
};

describe("ComeOn normalization", () => {
  it("joins markets with selections and preserves decimal odds", () => {
    const result = normalizeState(state,4607541);
    expect(result.event?.id).toBe(4607541);
    expect(result.markets).toHaveLength(1);
    expect(result.markets[0].selections.map((x: any) => x.odds)).toEqual([1.38,2.65]);
    expect(result.counts).toEqual({events:1,markets:1,selections:2});
  });
  it("merges initial state frames by provider IDs", () => {
    const result = mergeInitialState([
      {payload:[{type:"INITIAL_STATE",payload:{events:state.events,markets:state.markets,selections:state.selections.slice(0,1)}}]},
      {payload:[{type:"INITIAL_STATE",payload:{events:state.events,markets:state.markets,selections:state.selections.slice(1)}}]}
    ]);
    expect(result.events).toHaveLength(1);
    expect(result.markets).toHaveLength(1);
    expect(result.selections).toHaveLength(2);
  });
});
