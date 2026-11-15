//! Generates the wire types from shared/widget-contract/widget-contract.schema.json, the
//! same file the web app's TypeScript types (shared/widget-contract/generated.ts) come
//! from. Nothing is checked in on this side: the types are rebuilt whenever the schema
//! changes, so the Rust host can never lag the schema.

use std::{env, fs, path::PathBuf};

fn main() {
    let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let schema_path = manifest.join("../../../shared/widget-contract/widget-contract.schema.json");
    println!("cargo:rerun-if-changed={}", schema_path.display());

    let text = fs::read_to_string(&schema_path)
        .unwrap_or_else(|e| panic!("reading {}: {e}", schema_path.display()));
    let schema: schemars::schema::RootSchema =
        serde_json::from_str(&text).expect("the contract schema is not a valid JSON Schema");

    let mut settings = typify::TypeSpaceSettings::default();
    settings.with_derive("PartialEq".to_string());
    let mut space = typify::TypeSpace::new(&settings);
    space
        .add_root_schema(schema)
        .expect("typify could not translate the contract schema");

    let file = syn::parse2::<syn::File>(space.to_stream()).expect("typify emitted invalid Rust");
    let out = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR")).join("contract.rs");
    fs::write(&out, prettyplease::unparse(&file)).expect("writing the generated contract");
}
