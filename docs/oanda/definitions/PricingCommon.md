## Pricing Common Definitions

### PriceValue

The string representation of a Price for a Bucket.

<table class="parameter_table"><tbody><tr><th class="pt_15">Type</th><td class="pt_85">string</td></tr><tr><th>Format</th><td>A decimal number encodes as a string. The amount of precision provided depends on the Instrument.</td></tr></tbody></table>

### PriceBucket

A PriceBucket represents a price available for an amount of liquidity.

PriceBucket is an application/json object with the following Schema:

```
{
    # 
    # The Price offered by the PriceBucket
    # 
    price : (PriceValue),

    # 
    # The amount of liquidity offered by the PriceBucket
    # 
    liquidity : (integer or decimal if available)
}
```
