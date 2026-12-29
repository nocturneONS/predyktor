import { describe, expect, it } from "vitest";
import { buildVoteRanking, isVotingClosedError, parseVote, tipVoteFields } from "./tip-votes";

describe("parseVote", () => {
  it("accepts only {vote: up|down}", () => {
    expect(parseVote({ vote: "up" })).toBe("up");
    expect(parseVote({ vote: "down" })).toBe("down");
    expect(parseVote({ vote: "like" })).toBeNull();
    expect(parseVote({ vote: "up", extra: 1 })).toBeNull();
    expect(parseVote(null)).toBeNull();
    expect(parseVote([])).toBeNull();
  });
});

describe("tipVoteFields", () => {
  it("maps counts, my vote, trending and users choice", () => {
    const f = tipVoteFields({ votes_up: "11", votes_down: 2, my_vote: "down", top_voters_up: 5, voting_open: true });
    expect(f).toMatchObject({ votes_up: 11, votes_down: 2, my_vote: "down", voting_open: true, trending: true,
      like_count: 11, liked_by_me: false });
    expect(f.users_choice.active).toBe(true);
  });
  it("thresholds: trending needs more up than down, users choice needs 5 top voters", () => {
    const f = tipVoteFields({ votes_up: 10, votes_down: 10, top_voters_up: 4 });
    expect(tipVoteFields({ votes_up: 3, votes_down: 2 }).trending).toBe(true);
    expect(f.trending).toBe(false);
    expect(f.users_choice.active).toBe(false);
    expect(f.my_vote).toBeNull();
    expect(f.voting_open).toBe(false);
    expect(JSON.parse(JSON.stringify(f)).top_voters_up).toBeUndefined();
  });
});

describe("buildVoteRanking", () => {
  it("numbers positions, hides account ids and marks the caller", () => {
    const r = buildVoteRanking([
      { auth_user_id: "a", display_name: "A", hits: 3, votes: 4, accuracy: "0.75" },
      { auth_user_id: "b", display_name: "B", hits: 1, votes: 1, accuracy: 1 },
    ], "b");
    expect(r[0]).toEqual({ position: 1, display_name: "A", hits: 3, votes: 4, accuracy: 0.75, is_me: false, avatar: null });
    expect(r[1].is_me).toBe(true);
    expect(JSON.stringify(r)).not.toContain("auth_user_id");
  });
});

describe("isVotingClosedError", () => {
  it("recognises the database lock", () => {
    expect(isVotingClosedError(new Error("voting_closed"))).toBe(true);
    expect(isVotingClosedError(new Error("other"))).toBe(false);
  });
});
