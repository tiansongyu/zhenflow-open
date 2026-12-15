#![cfg_attr(not(test), deny(clippy::unwrap_used))]

pub mod auth;
pub mod config;
pub mod domain;
pub mod error;
pub mod provider;
pub mod ranking;
pub mod routes;
pub mod state;
