use crate::file_send::{Batch, Record};
use serde_json::{json, Value};
use std::{collections::VecDeque, sync::{Arc, Mutex}};
use uuid::Uuid;

#[derive(Clone, Default)]
pub struct Jobs(Arc<Mutex<State>>);

#[derive(Default)]
struct State {
    jobs: VecDeque<Job>,
    paused: bool,
}

struct Job {
    id: Uuid,
    peer: String,
    active: Option<Arc<Batch>>,
    unsaved: Vec<Record>,
    error: Option<String>,
}

pub struct Pause(Jobs);

impl Drop for Pause {
    fn drop(&mut self) {
        self.0.0.lock().expect("transfer job state").paused = false;
    }
}

impl Jobs {
    pub fn begin(&self, peer: &str, batch: Arc<Batch>) -> Result<Uuid, String> {
        if !peer.starts_with("localsend:") || peer.len() > 138 {
            return Err("Invalid peer identity".to_owned());
        }
        let mut state = self.0.lock().expect("transfer job state");
        if state.paused {
            return Err("Wait for the current operation to complete".to_owned());
        }
        if state.jobs.iter().any(|job| job.active.is_some() && job.peer == peer) {
            return Err("A transfer to this device is already running".to_owned());
        }
        if state.jobs.len() >= 20 {
            let finished = state.jobs.iter().position(|job| job.active.is_none()).ok_or("Too many active sends")?;
            state.jobs.remove(finished);
        }
        let id = Uuid::new_v4();
        state.jobs.push_back(Job {
            id, peer: peer.to_owned(), active: Some(batch), unsaved: Vec::new(), error: None,
        });
        Ok(id)
    }

    pub fn finish(&self, id: Uuid, error: Option<String>, unsaved: Vec<Record>) {
        let mut state = self.0.lock().expect("transfer job state");
        if let Some(job) = state.jobs.iter_mut().find(|job| job.id == id) {
            job.active = None;
            job.error = error;
            job.unsaved = unsaved;
        }
    }

    pub fn snapshot(&self) -> (Vec<Value>, Vec<Record>) {
        let state = self.0.lock().expect("transfer job state");
        let mut jobs = Vec::with_capacity(state.jobs.len());
        let mut records = Vec::new();
        for job in &state.jobs {
            let status = if let Some(batch) = &job.active {
                records.extend(batch.snapshot());
                "sending"
            } else {
                records.extend(job.unsaved.iter().cloned());
                if job.error.is_some() { "failed" } else { "finished" }
            };
            jobs.push(json!({ "id": job.id, "state": status, "error": job.error }));
        }
        (jobs, records)
    }

    pub fn cancel(&self, id: Uuid) -> bool {
        let state = self.0.lock().expect("transfer job state");
        if let Some(batch) = state.jobs.iter().filter_map(|job| job.active.as_ref()).find(|batch| batch.contains(id)) {
            batch.cancel();
            true
        } else {
            false
        }
    }

    pub fn shutdown(&self) {
        let state = self.0.lock().expect("transfer job state");
        for batch in state.jobs.iter().filter_map(|job| job.active.as_ref()) {
            batch.cancel();
        }
    }

    pub fn pause(&self) -> Result<Pause, String> {
        let mut state = self.0.lock().expect("transfer job state");
        if state.paused || state.jobs.iter().any(|job| job.active.is_some()) {
            return Err("Finish active outgoing transfers before continuing".to_owned());
        }
        state.paused = true;
        Ok(Pause(self.clone()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_overlapping_sends_and_excludes_maintenance_until_jobs_finish() {
        let jobs = Jobs::default();
        let batch = || Arc::new(Batch::control());
        let id = jobs.begin("localsend:first", batch()).unwrap();
        assert!(jobs.begin("localsend:first", batch()).is_err());
        assert!(jobs.pause().is_err());

        let other = jobs.begin("localsend:second", batch()).unwrap();
        jobs.finish(other, Some("test error".to_owned()), Vec::new());
        jobs.finish(id, None, Vec::new());
        let (snapshot, _) = jobs.snapshot();
        assert_eq!(snapshot[0]["state"], "finished");
        assert_eq!(snapshot[1]["state"], "failed");

        let paused = jobs.pause().unwrap();
        assert!(jobs.begin("localsend:first", batch()).is_err());
        drop(paused);
        assert!(jobs.begin("localsend:first", batch()).is_ok());
    }
}
