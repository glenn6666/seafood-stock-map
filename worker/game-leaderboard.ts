import {GAME_RULE_VERSION} from '../web/src/lib/game-rules';

// All seafood/tool combinations compete together. Keep the exact combination
// from each player's best run, with the earliest run winning a personal tie.
export const GAME_LEADERBOARD_SQL=`WITH best AS (
 SELECT *,ROW_NUMBER() OVER(PARTITION BY player_hash ORDER BY score DESC,created_at,id) AS best_run
 FROM game_scores WHERE rule_version=?
), ranked AS (
 SELECT nickname,target,tool,score,caught,elapsed_sec AS seconds,created_at AS achievedAt,
 RANK() OVER(ORDER BY score DESC) AS rank FROM best WHERE best_run=1
)
SELECT rank,nickname,target,tool,score,caught,seconds,achievedAt FROM ranked
ORDER BY score DESC,achievedAt,nickname LIMIT 10`;

export async function gameLeaderboard(db:D1Database){
 const {results}=await db.prepare(GAME_LEADERBOARD_SQL).bind(GAME_RULE_VERSION).all();
 return {target:'all',entries:results,limit:10};
}
