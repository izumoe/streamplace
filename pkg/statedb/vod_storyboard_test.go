package statedb

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// A failed storyboard goes back to the queue for another try instead of
// staying locked, and a later enqueue for the same blob is the same task.
func TestVODStoryboardTaskRetries(t *testing.T) {
	WithAllDatabases(t, func(state *StatefulDB) {
		ctx := context.Background()
		calls := 0
		state.SetStoryboardGenerator(func(ctx context.Context, cid string) error {
			calls++
			if calls == 1 {
				return errors.New("transient")
			}
			return nil
		})
		require.NoError(t, state.EnqueueVODStoryboard(ctx, "bafyblob"))
		require.NoError(t, state.EnqueueVODStoryboard(ctx, "bafyblob"))
		run := func() *AppTask {
			task, err := state.DequeueTask(ctx, "test", TaskVODStoryboard)
			require.NoError(t, err)
			require.NotNil(t, task)
			_ = state.processTask(ctx, task)
			done, err := state.GetTask(ctx, task.ID)
			require.NoError(t, err)
			return done
		}
		require.Equal(t, TaskStatusPending, run().Status)
		require.Equal(t, TaskStatusCompleted, run().Status)
		require.Equal(t, 2, calls)

		// Re-enqueuing a completed task resets it to pending so evicted storyboards can rebuild.
		require.NoError(t, state.EnqueueVODStoryboard(ctx, "bafyblob"))
		requeued, err := state.GetTaskByKey(ctx, "vod_storyboard:bafyblob")
		require.NoError(t, err)
		require.Equal(t, TaskStatusPending, requeued.Status)
		require.Equal(t, 0, requeued.TryCount)
		require.Equal(t, TaskStatusCompleted, run().Status)
		require.Equal(t, 3, calls)
	})
}

func TestVODStoryboardTaskReenqueuesFailedAfterCooldown(t *testing.T) {
	WithAllDatabases(t, func(state *StatefulDB) {
		ctx := context.Background()
		state.SetStoryboardGenerator(func(ctx context.Context, cid string) error {
			return errors.New("broken blob")
		})
		require.NoError(t, state.EnqueueVODStoryboard(ctx, "bafybroken"))
		for range 3 {
			task, err := state.DequeueTask(ctx, "test", TaskVODStoryboard)
			require.NoError(t, err)
			require.NotNil(t, task)
			_ = state.processTask(ctx, task)
		}
		failed, err := state.GetTaskByKey(ctx, "vod_storyboard:bafybroken")
		require.NoError(t, err)
		require.Equal(t, TaskStatusFailed, failed.Status)

		// Immediate re-enqueue stays in cooldown.
		require.NoError(t, state.EnqueueVODStoryboard(ctx, "bafybroken"))
		stillFailed, err := state.GetTaskByKey(ctx, "vod_storyboard:bafybroken")
		require.NoError(t, err)
		require.Equal(t, TaskStatusFailed, stillFailed.Status)

		// Once cooldown elapses, re-enqueuing resets the failed task cleanly.
		require.NoError(t, state.DB.Model(&AppTask{}).Where("id = ?", failed.ID).
			Update("updated_at", time.Now().Add(-16*time.Minute)).Error)
		require.NoError(t, state.EnqueueVODStoryboard(ctx, "bafybroken"))
		requeued, err := state.GetTaskByKey(ctx, "vod_storyboard:bafybroken")
		require.NoError(t, err)
		require.Equal(t, TaskStatusPending, requeued.Status)
		require.Equal(t, 0, requeued.TryCount)
	})
}
